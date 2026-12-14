import crypto from 'node:crypto';
import { z } from 'zod';
import {
  LLMRouterInterface,
  OssRepository,
  OssTicket,
  SandboxCheckResult,
  SubmitOssTicketRequest,
} from '@brokerforge/shared';
import { HttpError } from '../errors.js';
import { getLlmRouter } from './aiBroker.js';
import { nodeSandboxProvider, SandboxDetailedResult } from './sandbox.js';

const GITHUB_PR_URL_RE = /^https:\/\/github\.com\/([^/\s]+)\/([^/\s]+)\/pull\/(\d+)(?:[/?#].*)?$/i;

const OssMaintainerEvaluationSchema = z.object({
  approved: z.boolean(),
  score: z.number().min(0).max(100),
  aiReviewNotes: z.string().min(10).max(1200),
  checkedCriteria: z.array(z.string()).optional(),
  missingCriteria: z.array(z.string()).optional(),
});

export interface GitHubPrEvidence {
  url: string;
  owner: string;
  repo: string;
  pullNumber: number;
  title: string;
  state: string;
  merged: boolean;
  body: string;
  changedFiles: Array<{
    filename: string;
    status: string;
    additions: number;
    deletions: number;
    patch?: string;
  }>;
}

export interface OssReviewResult {
  approved: boolean;
  score: number;
  aiReviewNotes: string;
  checkedCriteria: string[];
  missingCriteria: string[];
  providerUsed: string;
  effectivePrUrl: string;
  githubPr: GitHubPrEvidence | null;
  sandbox: SandboxCheckResult | null;
}

async function fetchJsonWithTimeout(
  url: string,
  fetchFn: typeof fetch,
  timeoutMs = 5000
): Promise<{ ok: boolean; status: number; data: unknown }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const headers: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'BrokerForge-OSS-Maintainer/1.0',
    };
    if (process.env.GITHUB_TOKEN) {
      headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
    }
    const res = await fetchFn(url, { headers, signal: controller.signal });
    const data = await res.json().catch(() => null);
    return { ok: res.ok, status: res.status, data };
  } catch {
    return { ok: false, status: 0, data: null };
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchGitHubPrEvidence(
  prUrl: string,
  fetchFn: typeof fetch = globalThis.fetch
): Promise<GitHubPrEvidence | null> {
  const match = GITHUB_PR_URL_RE.exec(prUrl.trim());
  if (!match) return null;

  const [, owner, repo, numStr] = match;
  const pullNumber = Number(numStr);
  if (!Number.isInteger(pullNumber) || pullNumber <= 0) return null;

  const baseUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${pullNumber}`;
  const [prRes, filesRes] = await Promise.all([
    fetchJsonWithTimeout(baseUrl, fetchFn, 5000),
    fetchJsonWithTimeout(`${baseUrl}/files?per_page=20`, fetchFn, 5000),
  ]);

  if (!prRes.ok || !prRes.data || typeof prRes.data !== 'object') {
    return null;
  }

  const prObj = prRes.data as Record<string, unknown>;
  const rawFiles = Array.isArray(filesRes.data) ? filesRes.data : [];
  const changedFiles = rawFiles
    .filter((f): f is Record<string, unknown> => Boolean(f && typeof f === 'object'))
    .map((f) => ({
      filename: String(f.filename ?? ''),
      status: String(f.status ?? 'modified'),
      additions: Number(f.additions ?? 0),
      deletions: Number(f.deletions ?? 0),
      patch: typeof f.patch === 'string' ? f.patch.slice(0, 2500) : undefined,
    }))
    .filter((f) => f.filename.length > 0);

  return {
    url: prUrl.trim(),
    owner,
    repo,
    pullNumber,
    title: String(prObj.title ?? ''),
    state: String(prObj.state ?? 'open'),
    merged: Boolean(prObj.merged),
    body: typeof prObj.body === 'string' ? prObj.body.slice(0, 1500) : '',
    changedFiles,
  };
}

function inferLanguage(
  files: Record<string, string>,
  repo?: OssRepository | null
): 'typescript' | 'javascript' | 'python' | 'markdown' | 'json' {
  const names = Object.keys(files);
  if (names.some((n) => /\.(ts|mts|tsx)$/i.test(n))) return 'typescript';
  if (names.some((n) => /\.(js|mjs|cjs)$/i.test(n))) return 'javascript';
  if (names.some((n) => /\.py$/i.test(n))) return 'python';
  if (names.some((n) => /\.json$/i.test(n))) return 'json';
  const lang = repo?.language.toLowerCase() ?? '';
  if (lang.includes('javascript')) return 'javascript';
  if (lang.includes('python')) return 'python';
  return 'typescript';
}

export async function reviewOssSubmission(
  input: {
    ticket: OssTicket;
    repository?: OssRepository | null;
    submission: SubmitOssTicketRequest;
  },
  deps: {
    router?: LLMRouterInterface;
    fetchFn?: typeof fetch;
  } = {}
): Promise<OssReviewResult> {
  const { ticket, repository, submission } = input;
  const prUrl = (submission.prUrl ?? submission.submissionPrUrl ?? '').trim() || null;
  const patchContent = submission.patchContent?.trim() || null;
  const files =
    submission.files && Object.keys(submission.files).length > 0 ? submission.files : null;

  let githubPr: GitHubPrEvidence | null = null;
  if (prUrl) {
    githubPr = await fetchGitHubPrEvidence(prUrl, deps.fetchFn ?? globalThis.fetch);
  }

  const hasReachablePr = Boolean(githubPr);
  const hasInlineArtifacts = Boolean(patchContent || files);

  if (!hasReachablePr && !hasInlineArtifacts) {
    throw new HttpError(
      422,
      'UNVERIFIED_OSS_SUBMISSION',
      prUrl
        ? `Could not fetch reachable GitHub PR data for "${prUrl}" and no patchContent or files were provided. Supply a live public GitHub PR URL or include patchContent/files.`
        : 'OSS submission requires a reachable GitHub PR URL or verifiable patchContent/files.'
    );
  }

  // Run security/leak scan on patchContent if provided
  if (patchContent) {
    const patchCheck = await nodeSandboxProvider.runCheck({
      runId: `oss-patch-${ticket.id.slice(0, 8)}-${crypto.randomBytes(2).toString('hex')}`,
      language: 'markdown',
      files: { 'patch.diff': patchContent },
    });
    if (!patchCheck.passed) {
      throw new HttpError(
        422,
        'SANDBOX_SECURITY_VIOLATION',
        patchCheck.summary,
        { runId: patchCheck.runId, logs: patchCheck.logs }
      );
    }
  }

  let sandboxResult: SandboxDetailedResult | null = null;
  if (files) {
    const runId = `oss-${ticket.id.slice(0, 8)}-${crypto.randomBytes(2).toString('hex')}`;
    const res = (await nodeSandboxProvider.runCheck({
      runId,
      language: inferLanguage(files, repository),
      files,
    })) as SandboxDetailedResult;
    sandboxResult = res;

    if (res.securityViolation) {
      throw new HttpError(
        422,
        'SANDBOX_SECURITY_VIOLATION',
        res.summary,
        {
          runId: res.runId,
          violations: res.testResults?.securityViolations ?? [],
          logs: res.logs,
        }
      );
    }
  }

  const router = deps.router ?? getLlmRouter();

  let evalData: z.infer<typeof OssMaintainerEvaluationSchema>;
  let providerUsed: string;

  try {
    const llmRes = await router.routeAndGenerateStructured({
      schemaName: 'OssMaintainerReview',
      schema: OssMaintainerEvaluationSchema,
      temperature: 0.1,
      maxTokens: 1200,
      messages: [
        {
          role: 'system',
          content: [
            'You are a strict AI Open-Source Maintainer reviewing a contributor PR/patch submission.',
            'Evaluate the submission against the ticket title, description, and every item in acceptanceCriteria.',
            'Approve (approved=true) ONLY if concrete implementation evidence (code files, patch diff, or GitHub PR changes) substantively satisfies the acceptance criteria and sandbox checks did not fail.',
            'Reject (approved=false) trivial, incomplete, unrelated, or failing submissions with specific, constructive aiReviewNotes and missingCriteria.',
          ].join(' '),
        },
        {
          role: 'user',
          content: JSON.stringify({
            repository: repository
              ? {
                  name: repository.name,
                  language: repository.language,
                  maintainerNotes: repository.aiMaintainerNotes,
                }
              : null,
            ticket: {
              id: ticket.id,
              title: ticket.title,
              description: ticket.description,
              acceptanceCriteria: ticket.acceptanceCriteria,
            },
            submission: {
              prUrl,
              summary: submission.summary ?? null,
              notes: submission.notes ?? null,
              patchContent: patchContent ? patchContent.slice(0, 6000) : null,
              files: files
                ? Object.fromEntries(
                    Object.entries(files).map(([k, v]) => [k, String(v).slice(0, 4000)])
                  )
                : null,
              githubPr,
            },
            sandboxVerification: sandboxResult
              ? {
                  passed: sandboxResult.passed,
                  exitCode: sandboxResult.exitCode,
                  summary: sandboxResult.summary,
                  logs: sandboxResult.logs.slice(0, 25),
                }
              : null,
          }),
        },
      ],
    });
    evalData = llmRes.data;
    providerUsed = llmRes.providerId;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new HttpError(
      503,
      'LLM_UNAVAILABLE',
      `AI Maintainer LLM evaluation unavailable: ${msg}`
    );
  }

  let approved = evalData.approved;
  let aiReviewNotes = evalData.aiReviewNotes;
  const checkedCriteria = evalData.checkedCriteria ?? [];
  const missingCriteria = [...(evalData.missingCriteria ?? [])];

  if (sandboxResult && !sandboxResult.passed) {
    approved = false;
    aiReviewNotes = `Sandbox verification failed (${sandboxResult.summary}). ${aiReviewNotes}`;
    missingCriteria.unshift('All submitted code & unit tests must compile and pass in isolated sandbox');
  }

  return {
    approved,
    score: approved ? evalData.score : Math.min(evalData.score, 59),
    aiReviewNotes,
    checkedCriteria,
    missingCriteria,
    providerUsed,
    effectivePrUrl: prUrl ?? `inline://patch/${ticket.id.slice(0, 8)}`,
    githubPr,
    sandbox: sandboxResult,
  };
}

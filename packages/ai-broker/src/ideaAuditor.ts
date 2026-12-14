import {
  IdeaAuditResult,
  IdeaAuditResultSchema,
  LLMRouterInterface,
  VaultIdea,
} from '@brokerforge/shared';
import { z } from 'zod';
import { createLLMRouterFromEnv, LLMRouter } from './router.js';
import {
  computeCombinedTextSimilarity,
  computeTextEmbedding128,
  tokenizeNormalized,
} from './similarity.js';

export interface VaultIdeaCorpusItem {
  id: string;
  title: string;
  redactedSummary: string;
  fullDescription?: string;
  problemStatement?: string;
  domain: string;
  embedding?: number[] | null;
}

export interface PrecomputedSimilarityItem {
  ideaId: string;
  similarity: number;
  title?: string;
  redactedSummary?: string;
  domain?: string;
}

export interface AuditIdeaInput {
  idea: {
    id?: string;
    ideatorId?: string;
    title: string;
    problemStatement: string;
    fullDescription: string;
    domain: string;
    targetAudience: string;
    techHints?: string[];
  };
  existingIdeas?: VaultIdeaCorpusItem[];
  precomputedSimilarities?: PrecomputedSimilarityItem[];
  candidateEmbedding?: number[];
  router?: LLMRouterInterface;
  allowFallback?: boolean;
}

const LlmAuditResponseSchema = z.object({
  noveltyScore: z.number().min(0).max(100),
  feasibilityScore: z.number().min(0).max(100),
  semanticUniquenessScore: z.number().min(0).max(100),
  isGenericCloneOrSpam: z.boolean(),
  rawIdeaValuationUsd: z.number().min(0).max(50_000),
  suggestedBuildBudgetUsd: z.number().min(0).max(200_000),
  redactedSummary: z.string().min(10).max(580),
  auditRationale: z.string().min(10).max(1000),
});

interface AntiSpamAssessment {
  passed: boolean;
  reason: string | null;
}

function evaluateAntiSpam(idea: AuditIdeaInput['idea']): AntiSpamAssessment {
  const title = idea.title.trim();
  const problem = idea.problemStatement.trim();
  const desc = idea.fullDescription.trim();
  const combined = `${title} ${problem} ${desc}`.toLowerCase();

  if (title.length < 5 || problem.length < 15 || desc.length < 30) {
    return {
      passed: false,
      reason: 'Submission is too brief to specify a verifiable problem and technical architecture.',
    };
  }

  const spamPatterns = [
    /\blorem ipsum\b/i,
    /\basdf+\b/i,
    /\bqwerty+\b/i,
    /(.)\1{6,}/i,
    /\b(test\s+){3,}/i,
    /\bfree money\b/i,
  ];
  for (const pat of spamPatterns) {
    if (pat.test(combined)) {
      return {
        passed: false,
        reason: 'Submission matched automated spam/gibberish filter patterns.',
      };
    }
  }

  const allTokens = tokenizeNormalized(combined, false);
  const meaningfulTokens = tokenizeNormalized(combined, true);
  const uniqueMeaningful = new Set(meaningfulTokens);

  if (allTokens.length < 12 || uniqueMeaningful.size < 8) {
    return {
      passed: false,
      reason: 'Insufficient domain specificity (requires concrete problem, users, and technical scope).',
    };
  }

  const counts = new Map<string, number>();
  for (const tok of allTokens) {
    counts.set(tok, (counts.get(tok) ?? 0) + 1);
  }
  const maxFreq = Math.max(...counts.values());
  if (maxFreq / allTokens.length > 0.35 || uniqueMeaningful.size / allTokens.length < 0.22) {
    return {
      passed: false,
      reason: 'High token repetition / low information entropy detected.',
    };
  }

  return { passed: true, reason: null };
}

function sanitizeSummary(raw: string, ideatorId?: string, fallbackTitle?: string): string {
  let clean = raw.replace(/\s+/g, ' ').trim();
  if (ideatorId) {
    clean = clean.split(ideatorId).join('[redacted]');
  }
  clean = clean.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[redacted-email]');
  if (clean.length < 12) {
    clean = `Redacted ${fallbackTitle ?? 'software'} concept with clean-room execution scope.`;
  }
  return clean.slice(0, 580);
}

function buildDeterministicAudit(
  idea: AuditIdeaInput['idea'],
  antiSpam: AntiSpamAssessment,
  maxSimilarityScore: number,
  closestId: string | null
): z.infer<typeof LlmAuditResponseSchema> {
  const techCount = idea.techHints?.length ?? 0;
  const wordCount = tokenizeNormalized(`${idea.problemStatement} ${idea.fullDescription}`, true).length;

  const deterministicUniqueness = Math.round(
    Math.max(0, Math.min(100, (1 - maxSimilarityScore) * 110))
  );
  const isDuplicate = maxSimilarityScore >= 0.72;

  const noveltyScore = !antiSpam.passed
    ? 18
    : isDuplicate
      ? Math.min(34, deterministicUniqueness)
      : Math.min(96, Math.max(66, Math.round(deterministicUniqueness * 0.85 + Math.min(18, wordCount * 0.35))));

  const feasibilityScore = !antiSpam.passed
    ? 22
    : Math.min(95, Math.max(64, 62 + techCount * 5 + Math.min(18, Math.floor(wordCount / 3))));

  const rawIdeaValuationUsd =
    !antiSpam.passed || isDuplicate
      ? 0
      : Math.round((noveltyScore * 4.5 + feasibilityScore * 2.5) / 10) * 10;

  const suggestedBuildBudgetUsd =
    !antiSpam.passed || isDuplicate
      ? 0
      : Math.round((1100 + (100 - feasibilityScore) * 28 + techCount * 140) / 50) * 50;

  const redactedSummary = sanitizeSummary(
    `${idea.domain.toUpperCase()} concept targeting ${idea.targetAudience}: ${idea.problemStatement}`,
    idea.ideatorId,
    idea.title
  );

  const auditRationale = !antiSpam.passed
    ? antiSpam.reason ?? 'Rejected by anti-spam quality gate.'
    : isDuplicate
      ? `Rejected as semantic duplicate (similarity ${(maxSimilarityScore * 100).toFixed(1)}% against vault idea ${closestId ?? 'existing entry'}).`
      : `Passed anti-spam and semantic uniqueness checks (max vault similarity ${(maxSimilarityScore * 100).toFixed(1)}%). Concrete ${idea.domain} scope with clear build boundary.`;

  return {
    noveltyScore,
    feasibilityScore,
    semanticUniquenessScore: isDuplicate ? Math.min(35, deterministicUniqueness) : deterministicUniqueness,
    isGenericCloneOrSpam: !antiSpam.passed || isDuplicate,
    rawIdeaValuationUsd,
    suggestedBuildBudgetUsd,
    redactedSummary,
    auditRationale,
  };
}

/**
 * Evaluates a submitted raw idea for anti-spam quality, semantic uniqueness against the vault,
 * buildability/feasibility, initial valuation, and Instant Conditional Bounty eligibility.
 */
export async function auditIdea(input: AuditIdeaInput): Promise<IdeaAuditResult> {
  const { idea } = input;
  const antiSpam = evaluateAntiSpam(idea);
  const router =
    input.router ??
    createLLMRouterFromEnv({
      includeFallback: input.allowFallback !== false,
    });

  const candidateText = `${idea.title} ${idea.problemStatement} ${idea.fullDescription}`;
  let candidateEmbedding: number[];
  if (input.candidateEmbedding && input.candidateEmbedding.length > 0) {
    candidateEmbedding = input.candidateEmbedding;
  } else if (!antiSpam.passed) {
    candidateEmbedding = computeTextEmbedding128(candidateText);
  } else {
    const maybeEmbedder = router as Partial<LLMRouter>;
    if (typeof maybeEmbedder.embedText === 'function') {
      try {
        candidateEmbedding = await maybeEmbedder.embedText(candidateText);
      } catch (err) {
        if (input.allowFallback === false) throw err;
        candidateEmbedding = computeTextEmbedding128(candidateText);
      }
    } else {
      candidateEmbedding = computeTextEmbedding128(candidateText);
    }
  }

  const simById = new Map<
    string,
    { ideaId: string; similarity: number; title?: string; redactedSummary?: string; domain?: string }
  >();

  for (const existing of input.existingIdeas ?? []) {
    if (idea.id && existing.id === idea.id) continue;
    const existingText = `${existing.title} ${existing.problemStatement ?? ''} ${
      existing.fullDescription ?? existing.redactedSummary
    }`;
    const sim = computeCombinedTextSimilarity(
      candidateText,
      candidateEmbedding,
      existingText,
      existing.embedding
    );
    simById.set(existing.id, {
      ideaId: existing.id,
      similarity: sim,
      title: existing.title,
      redactedSummary: existing.redactedSummary,
      domain: existing.domain,
    });
  }

  for (const pre of input.precomputedSimilarities ?? []) {
    if (idea.id && pre.ideaId === idea.id) continue;
    const prev = simById.get(pre.ideaId);
    const mergedSim = Math.max(prev?.similarity ?? 0, Math.max(0, Math.min(1, pre.similarity)));
    simById.set(pre.ideaId, {
      ideaId: pre.ideaId,
      similarity: mergedSim,
      title: pre.title ?? prev?.title,
      redactedSummary: pre.redactedSummary ?? prev?.redactedSummary,
      domain: pre.domain ?? prev?.domain,
    });
  }

  const rankedClosest = [...simById.values()].sort((a, b) => b.similarity - a.similarity);
  const topClosest = rankedClosest[0] ?? null;
  const maxSimilarityScore = topClosest ? Number(topClosest.similarity.toFixed(4)) : 0;
  const closestExistingIdeaId = topClosest ? topClosest.ideaId : null;

  let auditData: z.infer<typeof LlmAuditResponseSchema>;
  let providerUsed = 'deterministic-gate';

  // Skip remote LLM spend if the deterministic anti-spam or exact-duplicate gate already failed cleanly.
  if (!antiSpam.passed || maxSimilarityScore >= 0.85) {
    auditData = buildDeterministicAudit(idea, antiSpam, maxSimilarityScore, closestExistingIdeaId);
  } else {
    const closestSummaries = rankedClosest.slice(0, 3).map((item) => ({
      ideaId: item.ideaId,
      domain: item.domain ?? 'unknown',
      similarity: item.similarity,
      redactedSummary: item.redactedSummary ?? item.title ?? 'Existing vault entry',
    }));

    try {
      const llmRes = await router.routeAndGenerateStructured({
        schemaName: 'IdeaAudit',
        schema: LlmAuditResponseSchema,
        temperature: 0.15,
        messages: [
          {
            role: 'system',
            content: [
              'You are the BrokerForge Idea Vault Auditor.',
              'Assess software idea novelty, technical feasibility (0-100), and semantic uniqueness (0-100) against existing vault summaries.',
              'Reject generic clones or vague buzzword fluff by setting isGenericCloneOrSpam=true.',
              'Write redactedSummary without revealing the ideator identity or secret implementation algorithm.',
              'Provide realistic USD valuations: rawIdeaValuationUsd (250-1500 for solid ideas) and suggestedBuildBudgetUsd (1000-8000 for MVP build).',
            ].join(' '),
          },
          {
            role: 'user',
            content: JSON.stringify({
              submittedIdea: {
                title: idea.title,
                domain: idea.domain,
                targetAudience: idea.targetAudience,
                problemStatement: idea.problemStatement,
                fullDescription: idea.fullDescription,
                techHints: idea.techHints ?? [],
              },
              closestVaultEntriesRedacted: closestSummaries,
              computedMaxVaultSimilarity: maxSimilarityScore,
            }),
          },
        ],
      });
      auditData = llmRes.data;
      providerUsed = llmRes.providerId;
    } catch (err) {
      if (input.allowFallback === false) throw err;
      auditData = buildDeterministicAudit(idea, antiSpam, maxSimilarityScore, closestExistingIdeaId);
      providerUsed = 'deterministic-fallback';
    }
  }

  const deterministicUniquenessFloor = Math.round(
    Math.max(0, Math.min(100, (1 - maxSimilarityScore) * 112))
  );
  const hardDuplicate = maxSimilarityScore >= 0.72;
  const antiSpamPassed = antiSpam.passed && !auditData.isGenericCloneOrSpam;

  const semanticUniquenessScore = hardDuplicate
    ? Math.min(35, deterministicUniquenessFloor, Math.round(auditData.semanticUniquenessScore))
    : Math.max(0, Math.min(100, Math.round(Math.min(auditData.semanticUniquenessScore, deterministicUniquenessFloor + 8))));

  const noveltyScore = !antiSpamPassed
    ? Math.min(35, Math.round(auditData.noveltyScore))
    : hardDuplicate
      ? Math.min(35, Math.round(auditData.noveltyScore))
      : Math.max(0, Math.min(100, Math.round(auditData.noveltyScore)));

  const feasibilityScore = !antiSpamPassed
    ? Math.min(40, Math.round(auditData.feasibilityScore))
    : Math.max(0, Math.min(100, Math.round(auditData.feasibilityScore)));

  const qualifiesForInstantBounty =
    antiSpamPassed &&
    !hardDuplicate &&
    semanticUniquenessScore >= 60 &&
    noveltyScore >= 60 &&
    feasibilityScore >= 55;

  const conditionalBountyCredits = qualifiesForInstantBounty
    ? Math.round((noveltyScore * 0.55 + feasibilityScore * 0.4 + semanticUniquenessScore * 0.45) * 1.25)
    : 0;

  const rawIdeaValuationUsd = qualifiesForInstantBounty
    ? Math.max(150, Math.round(auditData.rawIdeaValuationUsd))
    : 0;
  const suggestedBuildBudgetUsd = qualifiesForInstantBounty
    ? Math.max(600, Math.round(auditData.suggestedBuildBudgetUsd))
    : 0;

  return IdeaAuditResultSchema.parse({
    ...(idea.id ? { ideaId: idea.id } : {}),
    noveltyScore,
    feasibilityScore,
    semanticUniquenessScore,
    antiSpamPassed,
    qualifiesForInstantBounty,
    conditionalBountyCredits,
    rawIdeaValuationUsd,
    suggestedBuildBudgetUsd,
    redactedSummary: sanitizeSummary(auditData.redactedSummary, idea.ideatorId, idea.title),
    auditRationale: hardDuplicate
      ? `Duplicate similarity ${(maxSimilarityScore * 100).toFixed(1)}% with vault entry ${closestExistingIdeaId ?? 'unknown'}. ${auditData.auditRationale}`
      : auditData.auditRationale,
    closestExistingIdeaId,
    maxSimilarityScore,
    providerUsed,
  });
}

export type AuditIdeaCorpus = Pick<
  VaultIdea,
  'id' | 'title' | 'redactedSummary' | 'fullDescription' | 'problemStatement' | 'domain' | 'embedding'
>;

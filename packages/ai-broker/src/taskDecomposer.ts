import crypto from 'node:crypto';
import {
  CleanRoomTaskPacket,
  DecomposeProjectRequest,
  DecomposeProjectResponse,
  DecomposeProjectResponseSchema,
  ExecutionMode,
  LLMRouterInterface,
  TaskKind,
  TrustLevel,
  sanitizeTaskToCleanRoomPacket,
} from '@brokerforge/shared';
import { z } from 'zod';
import { createLLMRouterFromEnv } from './router.js';

export interface DecomposeAndRouteInput {
  request: DecomposeProjectRequest;
  aiEmployeeMaxBountyUsd?: number;
  taskBudgetRatio?: number;
  extraRedactedTerms?: string[];
  router?: LLMRouterInterface;
  allowFallback?: boolean;
}

const RawLlmPacketSchema = z.object({
  taskKind: z.string(),
  title: z.string().min(3).max(200),
  objective: z.string().min(5),
  inputContract: z.record(z.unknown()),
  outputContract: z.record(z.unknown()),
  acceptanceCriteria: z.array(z.string()).min(1),
  sanitizedContext: z.string().min(5),
  requiredLevel: z.string(),
  budgetShareWeight: z.number().positive(),
});

type RawLlmPacket = z.infer<typeof RawLlmPacketSchema>;

const LlmDecompositionSchema = z.object({
  packets: z.array(RawLlmPacketSchema).min(3).max(6),
  routingNotes: z.string().min(10).max(800),
});

/**
 * Resolves the canonical internal AI Employee persona identifier for a task kind.
 */
export function resolveAiEmployeeName(taskKind: TaskKind): string {
  switch (taskKind) {
    case 'build':
      return 'brokerforge-build-ai-v1';
    case 'qa':
      return 'brokerforge-qa-ai-v1';
    case 'analytics':
      return 'brokerforge-analytics-ai-v1';
    case 'marketing':
      return 'brokerforge-gtm-ai-v1';
    case 'oss':
      return 'brokerforge-oss-ai-v1';
  }
}

function normalizeTaskKind(raw: string): TaskKind {
  const lower = raw.trim().toLowerCase();
  if (lower.includes('qa') || lower.includes('test') || lower.includes('verify')) return 'qa';
  if (lower.includes('analytic') || lower.includes('telemetry') || lower.includes('metric')) {
    return 'analytics';
  }
  if (
    lower.includes('market') ||
    lower.includes('gtm') ||
    lower.includes('growth') ||
    lower.includes('launch')
  ) {
    return 'marketing';
  }
  return 'build';
}

function normalizeWorkerLevel(raw: string, taskKind: TaskKind, budgetUsd: number): TrustLevel {
  const upper = raw.trim().toUpperCase();
  if (upper === 'L2' || upper === 'L3' || upper === 'L4' || upper === 'L5') {
    return upper;
  }
  if (taskKind === 'build') {
    if (budgetUsd >= 6000) return 'L4';
    return 'L3';
  }
  return 'L2';
}

/**
 * Strips any peer worker, buyer, ideator, email, or UUID leaks so packets remain strictly clean-room.
 */
export function sanitizeCleanRoomText(text: string, extraRedactedTerms: string[] = []): string {
  let clean = text
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[redacted-contact]')
    .replace(
      /\b[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/gi,
      '[redacted-id]'
    )
    .replace(/@[a-z0-9_.-]{2,32}/gi, '[redacted-handle]')
    .replace(/\b(buyer|ideator|client|founder)\s+(name|handle|id)\s*[:=]\s*[^\s,;]+/gi, '[redacted-identity]');

  for (const term of extraRedactedTerms) {
    if (term && term.trim().length >= 3) {
      clean = clean.split(term.trim()).join('[redacted]');
    }
  }
  return clean.replace(/\s+/g, ' ').trim();
}

function decideExecutionMode(
  taskKind: TaskKind,
  requiredLevel: TrustLevel,
  bountyUsdc: number,
  aiEmployeeMaxBountyUsd: number,
  totalBudgetUsd: number
): ExecutionMode {
  if (totalBudgetUsd <= 350 && taskKind !== 'build') {
    return 'internal_ai_employee';
  }
  // Low-complexity analytics/telemetry or low-bounty QA/marketing packets route autonomously to internal AI Employees
  if (taskKind === 'analytics' && requiredLevel === 'L2' && bountyUsdc <= aiEmployeeMaxBountyUsd * 1.25) {
    return 'internal_ai_employee';
  }
  if (bountyUsdc <= aiEmployeeMaxBountyUsd && requiredLevel === 'L2' && taskKind !== 'build') {
    return 'internal_ai_employee';
  }
  if (taskKind === 'build' && bountyUsdc <= 120 && requiredLevel === 'L2') {
    return 'internal_ai_employee';
  }
  return 'human_or_agent';
}

function buildDeterministicPackets(
  request: DecomposeProjectRequest
): z.infer<typeof LlmDecompositionSchema> {
  const highTier = request.budgetUsd >= 4000;
  const buildLevel = highTier ? 'L4' : 'L3';
  const contextSnippet = `${request.domain} clean-room specification derived from approved project scope.`;

  return {
    packets: [
      {
        taskKind: 'build',
        title: `Core ${request.domain} Execution Engine & API Boundary`,
        objective: `Implement clean-room core service satisfying: ${request.buyerGoal.slice(0, 180)}`,
        inputContract: {
          domain: request.domain,
          configSchema: 'Record<string, unknown>',
          payload: 'ValidatedRequestJSON',
        },
        outputContract: {
          status: 'ok | error',
          result: 'StructuredExecutionOutput',
          auditDigest: 'sha256_hex',
        },
        acceptanceCriteria: [
          'Strict TypeScript input/output validation with zero unhandled rejections',
          'Deterministic error codes and idempotent request handling',
          'Self-contained module passing unit assertions',
        ],
        sanitizedContext: `${contextSnippet} Build solely against the inputContract and outputContract.`,
        requiredLevel: buildLevel,
        budgetShareWeight: 48,
      },
      {
        taskKind: 'qa',
        title: `Adversarial QA & Contract Verification Suite (${request.domain})`,
        objective: 'Develop automated boundary, fault-injection, and contract compliance test vectors.',
        inputContract: {
          moduleInterface: 'executeCoreWorkflow(input)',
          acceptanceCriteria: 'string[]',
        },
        outputContract: {
          passedAssertions: 'number',
          failedAssertions: 'number',
          adversarialVectors: 'string[]',
        },
        acceptanceCriteria: [
          'Covers happy path, malformed inputs, and boundary conditions',
          'Verifies deterministic behavior under concurrency',
        ],
        sanitizedContext: `${contextSnippet} Operate purely against the documented I/O contracts without peer assumptions.`,
        requiredLevel: 'L2',
        budgetShareWeight: 22,
      },
      {
        taskKind: 'analytics',
        title: `Telemetry Event Schema, SLOs & KPI Queries (${request.domain})`,
        objective: 'Define structured product telemetry events, latency SLO thresholds, and SQL KPI definitions.',
        inputContract: {
          lifecycleEvents: ['workflow.started', 'workflow.completed', 'workflow.failed'],
        },
        outputContract: {
          eventSchema: 'json',
          sqlKpis: 'string[]',
          alertThresholds: 'Record<string, number>',
        },
        acceptanceCriteria: [
          'Includes conversion, error-rate, and p95 latency tracking',
          'Contains zero PII fields in analytics payloads',
        ],
        sanitizedContext: `${contextSnippet} Self-contained telemetry specification packet.`,
        requiredLevel: 'L2',
        budgetShareWeight: 13,
      },
      {
        taskKind: 'marketing',
        title: `Clean-Room GTM Positioning, Launch Copy & Quickstart Docs`,
        objective: 'Produce technical landing page copy, differentiation matrix, and executable API quickstart guide.',
        inputContract: {
          targetDomain: request.domain,
          coreCapabilities: ['verified execution', 'audit trail', 'API-first workflow'],
        },
        outputContract: {
          landingCopyMarkdown: 'string',
          quickstartCurl: 'string[]',
          launchChecklist: 'string[]',
        },
        acceptanceCriteria: [
          'Includes copy-pasteable curl/SDK quickstart matching API contract',
          'Avoids unverified claims and states clear capability boundaries',
        ],
        sanitizedContext: `${contextSnippet} Focus strictly on technical positioning and user onboarding.`,
        requiredLevel: 'L2',
        budgetShareWeight: 17,
      },
    ],
    routingNotes:
      'Routed high-complexity core build to L3+ Human/Agent Uber queue while delegating low-bounty deterministic analytics telemetry to internal AI Employee for immediate turnaround.',
  };
}

function ensureAllFourRoles(
  rawPackets: RawLlmPacket[],
  fallbackPackets: RawLlmPacket[]
): Array<Omit<RawLlmPacket, 'taskKind'> & { taskKind: TaskKind }> {
  const normalized: Array<Omit<RawLlmPacket, 'taskKind'> & { taskKind: TaskKind }> = rawPackets.map(
    (p) => ({
      ...p,
      taskKind: normalizeTaskKind(p.taskKind),
    })
  );

  const presentKinds = new Set<TaskKind>(normalized.map((p) => p.taskKind));
  for (const fb of fallbackPackets) {
    const fbKind = normalizeTaskKind(fb.taskKind);
    if (!presentKinds.has(fbKind)) {
      normalized.push({ ...fb, taskKind: fbKind });
      presentKinds.add(fbKind);
    }
  }
  return normalized.slice(0, 6);
}

/**
 * Splits an unlocked project/idea into Uber-style fungible, clean-room role packets
 * (`build`, `qa`, `analytics`, `marketing`), sets L2-L5 complexity tiers & USDC bounties,
 * and decides Human/External-Agent vs Internal AI Employee routing.
 */
export async function decomposeAndRoute(
  input: DecomposeAndRouteInput
): Promise<DecomposeProjectResponse> {
  const { request } = input;
  const aiEmployeeMaxBountyUsd =
    input.aiEmployeeMaxBountyUsd ?? Math.max(210, Math.round(request.budgetUsd * 0.14));
  const taskBudgetRatio = input.taskBudgetRatio ?? 0.76;
  const extraRedactedTerms = input.extraRedactedTerms ?? [];

  const targetTaskPoolUsd = Math.max(100, Math.round(request.budgetUsd * taskBudgetRatio));
  const router =
    input.router ??
    createLLMRouterFromEnv({
      includeFallback: input.allowFallback !== false,
    });
  let chosen: z.infer<typeof LlmDecompositionSchema>;
  let providerUsed = 'deterministic-fallback';

  try {
    const llmRes = await router.routeAndGenerateStructured({
      schemaName: 'TaskDecomposition',
      schema: LlmDecompositionSchema,
      temperature: 0.2,
      messages: [
        {
          role: 'system',
          content: [
            'You are the BrokerForge Clean-Room Task Decomposer.',
            'Split the software project into 4 isolated fungible role packets covering: "build", "qa", "analytics", and "marketing".',
            'Each packet MUST contain strict inputContract and outputContract JSON objects, concrete acceptanceCriteria, and clean-room sanitizedContext.',
            'NEVER include buyer names, ideator names, peer worker identities, or internal secrets in any field.',
            'Set requiredLevel between L2 and L5 (never L1): typically build=L3 or L4, qa=L2, analytics=L2, marketing=L2.',
            'Assign realistic budgetShareWeight (e.g., build=48, qa=22, analytics=12, marketing=18) so core engineering carries the largest bounty and telemetry/analytics stays compact.',
          ].join(' '),
        },
        {
          role: 'user',
          content: JSON.stringify({
            title: sanitizeCleanRoomText(request.title, extraRedactedTerms),
            buyerGoal: sanitizeCleanRoomText(request.buyerGoal, extraRedactedTerms),
            domain: request.domain,
            budgetUsd: request.budgetUsd,
            timelineDays: request.timelineDays,
            ideaFullDescription: request.ideaFullDescription
              ? sanitizeCleanRoomText(request.ideaFullDescription, extraRedactedTerms)
              : undefined,
          }),
        },
      ],
    });
    chosen = llmRes.data;
    providerUsed = llmRes.providerId;
  } catch (err) {
    if (input.allowFallback === false) throw err;
    chosen = buildDeterministicPackets(request);
    providerUsed = 'deterministic-fallback';
  }

  const completedRawPackets = ensureAllFourRoles(
    chosen.packets,
    buildDeterministicPackets(request).packets
  );
  const weightSum =
    completedRawPackets.reduce((sum, p) => sum + (p.budgetShareWeight > 0 ? p.budgetShareWeight : 1), 0) ||
    1;

  // Allocate integer USDC bounties summing cleanly to targetTaskPoolUsd
  let allocated = 0;
  const rawBounties = completedRawPackets.map((p, idx) => {
    if (idx === completedRawPackets.length - 1) {
      return Math.max(25, targetTaskPoolUsd - allocated);
    }
    const share = Math.max(25, Math.round((p.budgetShareWeight / weightSum) * targetTaskPoolUsd));
    allocated += share;
    return share;
  });

  const packets: CleanRoomTaskPacket[] = completedRawPackets.map((raw, idx) => {
    const taskKind = normalizeTaskKind(raw.taskKind);
    const requiredLevel = normalizeWorkerLevel(raw.requiredLevel, taskKind, request.budgetUsd);
    const bountyUsdc = rawBounties[idx];
    const executionMode = decideExecutionMode(
      taskKind,
      requiredLevel,
      bountyUsdc,
      aiEmployeeMaxBountyUsd,
      request.budgetUsd
    );

    const deadlineDays =
      taskKind === 'build'
        ? Math.max(1, Math.round(request.timelineDays * 0.65))
        : taskKind === 'qa'
          ? Math.max(1, Math.round(request.timelineDays * 0.85))
          : Math.max(1, Math.round(request.timelineDays * 0.5));

    return sanitizeTaskToCleanRoomPacket({
      id: crypto.randomUUID(),
      projectId: request.projectId,
      taskKind,
      title: sanitizeCleanRoomText(raw.title, extraRedactedTerms).slice(0, 195),
      objective: sanitizeCleanRoomText(raw.objective, extraRedactedTerms),
      inputContract: Object.keys(raw.inputContract).length > 0 ? raw.inputContract : { input: 'json' },
      outputContract:
        Object.keys(raw.outputContract).length > 0 ? raw.outputContract : { output: 'json' },
      acceptanceCriteria: raw.acceptanceCriteria.map((c) =>
        sanitizeCleanRoomText(c, extraRedactedTerms)
      ),
      sanitizedContext: sanitizeCleanRoomText(raw.sanitizedContext, extraRedactedTerms),
      requiredLevel,
      bountyUsdc,
      executionMode,
      status: 'open',
      revisionInstructions: null,
      deadlineAt: new Date(Date.now() + deadlineDays * 86_400_000).toISOString(),
    });
  });

  const aiCount = packets.filter((p) => p.executionMode === 'internal_ai_employee').length;
  const humanCount = packets.length - aiCount;

  const routingNotes = `${sanitizeCleanRoomText(
    chosen.routingNotes,
    extraRedactedTerms
  )} [Allocated $${targetTaskPoolUsd} across ${packets.length} clean-room packets: ${aiCount} internal AI Employee(s), ${humanCount} Human/Agent Uber queue packet(s); escrow reserve retained for Ideator/Jury/Treasury splits.]`;

  return DecomposeProjectResponseSchema.parse({
    packets,
    routingNotes,
    providerUsed,
  });
}

import { z } from 'zod';
import {
  ActorKindSchema,
  ActorRoleSchema,
  DesiredAssetTypeSchema,
  TrustLevelSchema,
  WorkerSpecialtySchema,
} from './enums.js';
import {
  BlindIdeaTeaserSchema,
  CleanRoomTaskPacketSchema,
  JuryStructuredCommentsSchema,
  VaultIdeaSchema,
} from './entities.js';

export const RegisterActorRequestSchema = z.object({
  handle: z.string().min(2).max(64),
  displayName: z.string().min(1).max(120),
  actorKind: ActorKindSchema,
  roles: z.array(ActorRoleSchema).min(1),
  specialty: WorkerSpecialtySchema.nullable().optional(),
  walletAddress: z.string().nullable().optional(),
});
export type RegisterActorRequest = z.infer<typeof RegisterActorRequestSchema>;

export const SubmitIdeaRequestSchema = z.object({
  ideatorId: z.string().uuid(),
  title: z.string().min(3).max(200),
  problemStatement: z.string().min(10),
  fullDescription: z.string().min(20),
  domain: z.string().min(2).max(80),
  targetAudience: z.string().min(2).max(200),
  techHints: z.array(z.string()).default([]),
});
export type SubmitIdeaRequest = z.infer<typeof SubmitIdeaRequestSchema>;

export const IdeaAuditResultSchema = z.object({
  ideaId: z.string().uuid().optional(),
  noveltyScore: z.number().min(0).max(100),
  feasibilityScore: z.number().min(0).max(100),
  semanticUniquenessScore: z.number().min(0).max(100),
  antiSpamPassed: z.boolean(),
  qualifiesForInstantBounty: z.boolean(),
  conditionalBountyCredits: z.number().min(0),
  rawIdeaValuationUsd: z.number().min(0),
  suggestedBuildBudgetUsd: z.number().min(0),
  redactedSummary: z.string(),
  auditRationale: z.string(),
  closestExistingIdeaId: z.string().uuid().nullable(),
  maxSimilarityScore: z.number().min(0).max(1),
  providerUsed: z.string(),
});
export type IdeaAuditResult = z.infer<typeof IdeaAuditResultSchema>;

export const BuyerDiscoveryRequestSchema = z.object({
  buyerId: z.string().uuid().optional(),
  goal: z.string().min(5),
  budgetUsd: z.number().min(50),
  timelineDays: z.number().int().min(1).max(365),
  domain: z.string().min(2).max(80),
  desiredAsset: DesiredAssetTypeSchema,
  limit: z.number().int().min(1).max(12).optional(),
});
export type BuyerDiscoveryRequest = z.infer<typeof BuyerDiscoveryRequestSchema>;

export const BuyerDiscoveryResponseSchema = z.object({
  discoverySummary: z.string(),
  recommendedAsset: DesiredAssetTypeSchema,
  matches: z.array(BlindIdeaTeaserSchema),
  providerUsed: z.string(),
});
export type BuyerDiscoveryResponse = z.infer<typeof BuyerDiscoveryResponseSchema>;

export const UnlockIdeaRequestSchema = z.object({
  buyerId: z.string().uuid(),
  ideaId: z.string().uuid(),
  exclusiveLock: z.boolean().default(false),
});
export type UnlockIdeaRequest = z.infer<typeof UnlockIdeaRequestSchema>;

export const UnlockIdeaResponseSchema = z.object({
  idea: VaultIdeaSchema,
  creditsSpent: z.number().int().min(0),
  remainingCredits: z.number(),
  blindMatchLock: z.boolean(),
});
export type UnlockIdeaResponse = z.infer<typeof UnlockIdeaResponseSchema>;

export const DecomposeProjectRequestSchema = z.object({
  projectId: z.string().uuid(),
  title: z.string(),
  buyerGoal: z.string(),
  domain: z.string(),
  budgetUsd: z.number().min(50),
  timelineDays: z.number().int().min(1),
  ideaFullDescription: z.string().optional(),
});
export type DecomposeProjectRequest = z.infer<typeof DecomposeProjectRequestSchema>;

export const DecomposeProjectResponseSchema = z.object({
  packets: z.array(CleanRoomTaskPacketSchema),
  routingNotes: z.string(),
  providerUsed: z.string(),
});
export type DecomposeProjectResponse = z.infer<typeof DecomposeProjectResponseSchema>;

export const SubmitTaskDeliverableRequestSchema = z.object({
  workerActorId: z.string().uuid(),
  summary: z.string().min(5),
  deliverableArtifact: z.record(z.unknown()),
  testResults: z.record(z.unknown()).default({}),
  sandboxLogs: z.array(z.string()).default([]),
});
export type SubmitTaskDeliverableRequest = z.infer<typeof SubmitTaskDeliverableRequestSchema>;

export const VerifySandboxRequestSchema = z.object({
  deliverableArtifact: z.record(z.unknown()),
});
export type VerifySandboxRequest = z.infer<typeof VerifySandboxRequestSchema>;

export const SubmitOssTicketRequestSchema = z.object({
  prUrl: z.string().url().optional(),
  submissionPrUrl: z.string().url().optional(),
  patchContent: z.string().min(15).optional(),
  files: z.record(z.string()).optional(),
  summary: z.string().min(10).optional(),
  notes: z.string().optional(),
});
export type SubmitOssTicketRequest = z.infer<typeof SubmitOssTicketRequestSchema>;

export const CastJuryVoteRequestSchema = z.object({
  submissionId: z.string().uuid(),
  jurorActorId: z.string().uuid(),
  score: z.number().min(0).max(100),
  passed: z.boolean(),
  structuredComments: JuryStructuredCommentsSchema,
});
export type CastJuryVoteRequest = z.infer<typeof CastJuryVoteRequestSchema>;

export const BenchmarkRequestSchema = z.object({
  budgetUsd: z.number().min(100).max(1000000),
  domain: z.string().min(2).max(80).default('saas'),
  productTier: z.enum(['mvp', 'growth', 'enterprise']).default('mvp'),
});
export type BenchmarkRequest = z.infer<typeof BenchmarkRequestSchema>;

export const TopupCreditsRequestSchema = z.object({
  actorId: z.string().uuid(),
  usdcAmount: z.number().min(1).max(100000).optional(),
  creditsAmount: z.number().min(10).max(1000000).optional(),
  planName: z.string().default('usdc_conversion'),
});
export type TopupCreditsRequest = z.infer<typeof TopupCreditsRequestSchema>;

export function redactIdeaToTeaser(
  idea: z.infer<typeof VaultIdeaSchema>,
  fitScore: number
): z.infer<typeof BlindIdeaTeaserSchema> {
  return {
    ideaId: idea.id,
    domain: idea.domain,
    redactedTeaser: idea.redactedSummary,
    noveltyScore: idea.noveltyScore,
    feasibilityScore: idea.feasibilityScore,
    semanticUniquenessScore: idea.semanticUniquenessScore,
    fitScore,
    estimatedRawPriceUsd: idea.rawIdeaValuationUsd,
    estimatedBuildBudgetUsd: idea.suggestedBuildBudgetUsd,
    unlockCostCredits: idea.unlockCostCredits,
    blindMatchLock: idea.blindMatchLock,
    priorityHashPrefix: idea.priorityHash.slice(0, 14),
  };
}

export function sanitizeTaskToCleanRoomPacket(
  task: z.infer<typeof CleanRoomTaskPacketSchema> & Record<string, unknown>
): z.infer<typeof CleanRoomTaskPacketSchema> {
  return CleanRoomTaskPacketSchema.parse({
    id: task.id,
    projectId: task.projectId,
    taskKind: task.taskKind,
    title: task.title,
    objective: task.objective,
    inputContract: task.inputContract,
    outputContract: task.outputContract,
    acceptanceCriteria: task.acceptanceCriteria,
    sanitizedContext: task.sanitizedContext,
    requiredLevel: task.requiredLevel,
    bountyUsdc: task.bountyUsdc,
    executionMode: task.executionMode,
    status: task.status,
    revisionInstructions: task.revisionInstructions ?? null,
    deadlineAt: task.deadlineAt ?? null,
  });
}

export const LEVEL_MIN_XP: Record<z.infer<typeof TrustLevelSchema>, number> = {
  L1: 0,
  L2: 100,
  L3: 350,
  L4: 800,
  L5: 1500,
};

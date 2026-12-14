import { z } from 'zod';
import {
  ActorKindSchema,
  ActorRoleSchema,
  DesiredAssetTypeSchema,
  ExecutionModeSchema,
  IdeaBountyStatusSchema,
  LedgerCurrencySchema,
  LedgerEntryTypeSchema,
  OssTicketStatusSchema,
  ProjectStatusSchema,
  ProvenanceAssetTypeSchema,
  SettlementRailSchema,
  TaskKindSchema,
  TaskStatusSchema,
  TrustLevelNumberSchema,
  TrustLevelSchema,
  WorkerSpecialtySchema,
} from './enums.js';

export const ActorPublicSchema = z.object({
  id: z.string().uuid(),
  handle: z.string().min(2).max(64),
  displayName: z.string().min(1).max(120),
  actorKind: ActorKindSchema,
  roles: z.array(ActorRoleSchema).min(1),
  specialty: WorkerSpecialtySchema.nullable(),
  level: TrustLevelSchema,
  levelNumber: TrustLevelNumberSchema,
  xp: z.number().int().min(0),
  reputationScore: z.number().min(0).max(100),
  walletAddress: z.string().nullable(),
  apiKeyPrefix: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type ActorPublic = z.infer<typeof ActorPublicSchema>;

export const ActorRecordSchema = ActorPublicSchema.extend({
  apiKeyHash: z.string().nullable(),
});
export type ActorRecord = z.infer<typeof ActorRecordSchema>;

export const CreditsLedgerEntrySchema = z.object({
  id: z.string().uuid(),
  actorId: z.string().uuid(),
  entryType: LedgerEntryTypeSchema,
  currency: LedgerCurrencySchema,
  deltaAmount: z.number(),
  balanceAfter: z.number(),
  referenceType: z.string().nullable(),
  referenceId: z.string().nullable(),
  txHash: z.string().nullable(),
  note: z.string(),
  createdAt: z.string(),
});
export type CreditsLedgerEntry = z.infer<typeof CreditsLedgerEntrySchema>;

export const VaultIdeaSchema = z.object({
  id: z.string().uuid(),
  ideatorId: z.string().uuid(),
  title: z.string().min(3).max(200),
  redactedSummary: z.string().min(10).max(600),
  fullDescription: z.string().min(20),
  problemStatement: z.string().min(10),
  domain: z.string().min(2).max(80),
  targetAudience: z.string().min(2).max(200),
  techHints: z.array(z.string()),
  noveltyScore: z.number().min(0).max(100),
  feasibilityScore: z.number().min(0).max(100),
  semanticUniquenessScore: z.number().min(0).max(100),
  antiSpamPassed: z.boolean(),
  auditRationale: z.string(),
  bountyStatus: IdeaBountyStatusSchema,
  conditionalBountyCredits: z.number().min(0),
  rawIdeaValuationUsd: z.number().min(0),
  suggestedBuildBudgetUsd: z.number().min(0),
  unlockCostCredits: z.number().int().min(0),
  blindMatchLock: z.boolean(),
  exclusiveBuyerId: z.string().uuid().nullable(),
  priorityHash: z.string(),
  embedding: z.array(z.number()).nullable().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type VaultIdea = z.infer<typeof VaultIdeaSchema>;

/**
 * Redacted match returned to a Buyer before unlocking an idea.
 * Never reveals fullDescription or ideatorId.
 */
export const BlindIdeaTeaserSchema = z.object({
  ideaId: z.string().uuid(),
  domain: z.string(),
  redactedTeaser: z.string(),
  noveltyScore: z.number().min(0).max(100),
  feasibilityScore: z.number().min(0).max(100),
  semanticUniquenessScore: z.number().min(0).max(100),
  fitScore: z.number().min(0).max(100),
  estimatedRawPriceUsd: z.number().min(0),
  estimatedBuildBudgetUsd: z.number().min(0),
  unlockCostCredits: z.number().int().min(0),
  blindMatchLock: z.boolean(),
  priorityHashPrefix: z.string(),
});
export type BlindIdeaTeaser = z.infer<typeof BlindIdeaTeaserSchema>;

export const ProjectSchema = z.object({
  id: z.string().uuid(),
  buyerId: z.string().uuid(),
  ideaId: z.string().uuid().nullable(),
  desiredAsset: DesiredAssetTypeSchema,
  title: z.string().min(3).max(200),
  buyerGoal: z.string().min(5),
  domain: z.string().min(2).max(80),
  timelineDays: z.number().int().min(1).max(365),
  budgetUsd: z.number().min(0),
  escrowAmountUsdc: z.number().min(0),
  status: ProjectStatusSchema,
  juryVerificationScore: z.number().min(0).max(100).nullable(),
  specsHash: z.string().nullable(),
  settlementRail: SettlementRailSchema,
  escrowTxHash: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Project = z.infer<typeof ProjectSchema>;

/**
 * Isolated clean-room packet sent to human workers and external AI agents.
 * Contains strict I/O contracts and ZERO peer worker / buyer / ideator identities.
 */
export const CleanRoomTaskPacketSchema = z.object({
  id: z.string().uuid(),
  projectId: z.string().uuid(),
  taskKind: TaskKindSchema,
  title: z.string().min(3).max(200),
  objective: z.string().min(5),
  inputContract: z.record(z.unknown()),
  outputContract: z.record(z.unknown()),
  acceptanceCriteria: z.array(z.string()),
  sanitizedContext: z.string(),
  requiredLevel: TrustLevelSchema,
  bountyUsdc: z.number().min(0),
  executionMode: ExecutionModeSchema,
  status: TaskStatusSchema,
  revisionInstructions: z.string().nullable(),
  deadlineAt: z.string().nullable(),
});
export type CleanRoomTaskPacket = z.infer<typeof CleanRoomTaskPacketSchema>;

export const FungibleTaskSchema = CleanRoomTaskPacketSchema.extend({
  claimedByActorId: z.string().uuid().nullable(),
  assignedAiEmployee: z.string().nullable(),
  submittedAt: z.string().nullable(),
  settledAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type FungibleTask = z.infer<typeof FungibleTaskSchema>;

export const TaskSubmissionStatusSchema = z.enum([
  'submitted',
  'in_jury',
  'revision_requested',
  'approved',
  'rejected',
]);
export type TaskSubmissionStatus = z.infer<typeof TaskSubmissionStatusSchema>;

export const TaskSubmissionSchema = z.object({
  id: z.string().uuid(),
  taskId: z.string().uuid(),
  workerActorId: z.string().uuid().nullable(),
  isAiEmployee: z.boolean(),
  summary: z.string().min(5),
  deliverableArtifact: z.record(z.unknown()),
  testResults: z.record(z.unknown()),
  sandboxLogs: z.array(z.string()),
  artifactHash: z.string(),
  status: TaskSubmissionStatusSchema,
  createdAt: z.string(),
});
export type TaskSubmission = z.infer<typeof TaskSubmissionSchema>;

export const JuryStructuredCommentsSchema = z.object({
  strengths: z.array(z.string()),
  defects: z.array(z.string()),
  requestedChanges: z.array(z.string()),
  confidence: z.number().min(0).max(1),
});
export type JuryStructuredComments = z.infer<typeof JuryStructuredCommentsSchema>;

export const JuryVoteSchema = z.object({
  id: z.string().uuid(),
  submissionId: z.string().uuid(),
  projectId: z.string().uuid(),
  jurorActorId: z.string().uuid(),
  score: z.number().min(0).max(100),
  passed: z.boolean(),
  structuredComments: JuryStructuredCommentsSchema,
  outlierWeight: z.number().min(0).max(1),
  createdAt: z.string(),
});
export type JuryVote = z.infer<typeof JuryVoteSchema>;

export const JuryConsensusSchema = z.object({
  submissionId: z.string().uuid(),
  projectId: z.string().uuid(),
  weightedScore: z.number().min(0).max(100),
  voteCount: z.number().int().min(0),
  passed: z.boolean(),
  synthesizedRevisionTicket: z.string().nullable(),
  cleanRoomRevisionPrompt: z.string().nullable(),
  outlierJurorIds: z.array(z.string().uuid()),
});
export type JuryConsensus = z.infer<typeof JuryConsensusSchema>;

export const OssRepositorySchema = z.object({
  id: z.string().uuid(),
  slug: z.string(),
  name: z.string(),
  repoUrl: z.string(),
  description: z.string(),
  language: z.string(),
  aiMaintainerNotes: z.string(),
  createdAt: z.string(),
});
export type OssRepository = z.infer<typeof OssRepositorySchema>;

export const OssTicketSchema = z.object({
  id: z.string().uuid(),
  repoId: z.string().uuid(),
  title: z.string(),
  description: z.string(),
  acceptanceCriteria: z.array(z.string()),
  requiredLevel: TrustLevelSchema,
  xpReward: z.number().int().min(1),
  bountyCredits: z.number().int().min(0),
  status: OssTicketStatusSchema,
  claimedByActorId: z.string().uuid().nullable(),
  submissionPrUrl: z.string().nullable(),
  aiReviewNotes: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type OssTicket = z.infer<typeof OssTicketSchema>;

export const LicenseTypeSchema = z.enum([
  'EXCLUSIVE_VAULT_LOCK',
  'WORK_FOR_HIRE_COMMERCIAL',
]);
export type LicenseType = z.infer<typeof LicenseTypeSchema>;

export const ProvenanceCertificateSchema = z.object({
  id: z.string().uuid(),
  projectId: z.string().uuid().nullable(),
  ideaId: z.string().uuid().nullable(),
  buyerId: z.string().uuid(),
  assetType: ProvenanceAssetTypeSchema,
  title: z.string(),
  priorityHash: z.string(),
  specHash: z.string(),
  manifestUri: z.string(),
  licenseTermsHash: z.string(),
  licenseType: LicenseTypeSchema,
  tokenId: z.string().nullable(),
  chainId: z.number().int().nullable(),
  contractAddress: z.string().nullable(),
  txHash: z.string().nullable(),
  issuedAt: z.string(),
});
export type ProvenanceCertificate = z.infer<typeof ProvenanceCertificateSchema>;

export const BenchmarkBreakdownSchema = z.object({
  platform: z.enum(['brokerforge', 'upwork', 'cursor_solo']),
  label: z.string(),
  estimatedTotalUsd: z.number().min(0),
  estimatedTimelineDays: z.number().min(0.5),
  buyerManagementHours: z.number().min(0),
  independentQaScore: z.number().min(0).max(100),
  includesIdeationVault: z.boolean(),
  includesAnalyticsAndGtm: z.boolean(),
  includesIpProvenance: z.boolean(),
  lineItems: z.array(
    z.object({
      item: z.string(),
      costUsd: z.number(),
      notes: z.string(),
    })
  ),
  risksAndTradeoffs: z.array(z.string()),
});
export type BenchmarkBreakdown = z.infer<typeof BenchmarkBreakdownSchema>;

export const ComparisonBenchmarkSchema = z.object({
  budgetUsd: z.number().min(0),
  domain: z.string(),
  productTier: z.enum(['mvp', 'growth', 'enterprise']),
  brokerforge: BenchmarkBreakdownSchema,
  upwork: BenchmarkBreakdownSchema,
  cursorSolo: BenchmarkBreakdownSchema,
  recommendationSummary: z.string(),
});
export type ComparisonBenchmark = z.infer<typeof ComparisonBenchmarkSchema>;

export const ChatAttachmentMetaSchema = z.object({
  id: z.string(),
  name: z.string().min(1).max(240),
  mimeType: z.string().min(1).max(160),
  sizeBytes: z.number().int().min(0),
  kind: z.enum(['image', 'document', 'code', 'text']),
  previewDataUrl: z.string().optional(),
  extractedTextSnippet: z.string().optional(),
});
export type ChatAttachmentMeta = z.infer<typeof ChatAttachmentMetaSchema>;

export const ChatReferenceKindSchema = z.enum(['idea', 'project', 'task', 'oss_ticket']);
export type ChatReferenceKind = z.infer<typeof ChatReferenceKindSchema>;

export const ChatReferenceSchema = z.object({
  kind: ChatReferenceKindSchema,
  id: z.string().uuid(),
  label: z.string(),
  sublabel: z.string().optional(),
  href: z.string().optional(),
});
export type ChatReference = z.infer<typeof ChatReferenceSchema>;

export const BrokerChatSchema = z.object({
  id: z.string().uuid(),
  actorId: z.string().uuid(),
  title: z.string().min(1).max(200),
  pinned: z.boolean(),
  shareToken: z.string().nullable(),
  messageCount: z.number().int().min(0).optional(),
  lastMessagePreview: z.string().nullable().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type BrokerChat = z.infer<typeof BrokerChatSchema>;

export const BrokerChatMessageSchema = z.object({
  id: z.string().uuid(),
  chatId: z.string().uuid(),
  seq: z.number().int().min(1),
  role: z.enum(['user', 'assistant']),
  content: z.string(),
  providerUsed: z.string().nullable(),
  intent: z.string().nullable(),
  attachments: z.array(ChatAttachmentMetaSchema).default([]),
  references: z.array(ChatReferenceSchema).default([]),
  payload: z.record(z.unknown()).default({}),
  feedback: z.enum(['up', 'down']).nullable(),
  editedAt: z.string().nullable(),
  createdAt: z.string(),
});
export type BrokerChatMessage = z.infer<typeof BrokerChatMessageSchema>;

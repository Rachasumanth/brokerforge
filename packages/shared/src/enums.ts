import { z } from 'zod';

export const ActorKindSchema = z.enum(['human', 'ai_agent']);
export type ActorKind = z.infer<typeof ActorKindSchema>;

export const ActorRoleSchema = z.enum(['buyer', 'ideator', 'worker', 'jury']);
export type ActorRole = z.infer<typeof ActorRoleSchema>;

export const WorkerSpecialtySchema = z.enum(['dev', 'qa', 'analytics', 'marketer']);
export type WorkerSpecialty = z.infer<typeof WorkerSpecialtySchema>;

export const TrustLevelSchema = z.enum(['L1', 'L2', 'L3', 'L4', 'L5']);
export type TrustLevel = z.infer<typeof TrustLevelSchema>;

export const TrustLevelNumberSchema = z.union([
  z.literal(1),
  z.literal(2),
  z.literal(3),
  z.literal(4),
  z.literal(5),
]);
export type TrustLevelNumber = z.infer<typeof TrustLevelNumberSchema>;

export function levelToNumber(level: TrustLevel): TrustLevelNumber {
  return Number(level.slice(1)) as TrustLevelNumber;
}

export function numberToLevel(n: number): TrustLevel {
  const clamped = Math.max(1, Math.min(5, Math.round(n)));
  return `L${clamped}` as TrustLevel;
}

export const TaskKindSchema = z.enum(['build', 'qa', 'analytics', 'marketing', 'oss']);
export type TaskKind = z.infer<typeof TaskKindSchema>;

export const ExecutionModeSchema = z.enum(['human_or_agent', 'internal_ai_employee']);
export type ExecutionMode = z.infer<typeof ExecutionModeSchema>;

export const TaskStatusSchema = z.enum([
  'open',
  'claimed',
  'in_review',
  'revision_requested',
  'approved',
  'settled',
  'cancelled',
]);
export type TaskStatus = z.infer<typeof TaskStatusSchema>;

export const IdeaBountyStatusSchema = z.enum([
  'pending_audit',
  'rejected_spam',
  'rejected_duplicate',
  'conditional_bounty_issued',
  'unlocked_by_buyer',
  'vault_locked_exclusive',
]);
export type IdeaBountyStatus = z.infer<typeof IdeaBountyStatusSchema>;

export const DesiredAssetTypeSchema = z.enum(['raw_idea', 'polished_product']);
export type DesiredAssetType = z.infer<typeof DesiredAssetTypeSchema>;

export const ProjectStatusSchema = z.enum([
  'scoping',
  'matched',
  'in_build',
  'jury_review',
  'ready_for_settlement',
  'settled',
  'refunded',
]);
export type ProjectStatus = z.infer<typeof ProjectStatusSchema>;

export const ProvenanceAssetTypeSchema = z.enum([
  'raw_idea_vault_lock',
  'polished_product_work_for_hire',
]);
export type ProvenanceAssetType = z.infer<typeof ProvenanceAssetTypeSchema>;

export const LedgerCurrencySchema = z.enum(['CREDITS', 'USDC']);
export type LedgerCurrency = z.infer<typeof LedgerCurrencySchema>;

export const LedgerEntryTypeSchema = z.enum([
  'subscription_topup',
  'credits_grant',
  'idea_unlock_spend',
  'conditional_bounty_payout',
  'task_bounty_payout',
  'escrow_lock',
  'escrow_release',
  'escrow_refund',
  'platform_fee',
]);
export type LedgerEntryType = z.infer<typeof LedgerEntryTypeSchema>;

export const SettlementRailSchema = z.enum(['offchain_credits', 'evm_usdc_escrow']);
export type SettlementRail = z.infer<typeof SettlementRailSchema>;

export const OssTicketStatusSchema = z.enum(['open', 'claimed', 'submitted', 'merged', 'rejected']);
export type OssTicketStatus = z.infer<typeof OssTicketStatusSchema>;

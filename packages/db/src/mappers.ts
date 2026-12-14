import {
  ActorKind,
  ActorPublic,
  ActorRecord,
  ActorRole,
  BrokerChat,
  BrokerChatMessage,
  ChatAttachmentMeta,
  ChatReference,
  CreditsLedgerEntry,
  DesiredAssetType,
  ExecutionMode,
  FungibleTask,
  IdeaBountyStatus,
  JuryStructuredComments,
  JuryVote,
  LedgerCurrency,
  LedgerEntryType,
  LicenseType,
  OssRepository,
  OssTicket,
  OssTicketStatus,
  Project,
  ProjectStatus,
  ProvenanceAssetType,
  ProvenanceCertificate,
  SettlementRail,
  TaskKind,
  TaskStatus,
  TaskSubmission,
  TaskSubmissionStatus,
  TrustLevel,
  TrustLevelNumber,
  VaultIdea,
  WorkerSpecialty,
} from '@brokerforge/shared';

function toIso(val: unknown): string {
  if (val instanceof Date) return val.toISOString();
  return String(val);
}

function toNum(val: unknown, fallback = 0): number {
  if (val === null || val === undefined) return fallback;
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

export function mapActorPublic(row: Record<string, unknown>): ActorPublic {
  return {
    id: String(row.id),
    handle: String(row.handle),
    displayName: String(row.display_name),
    actorKind: row.actor_kind as ActorKind,
    roles: (row.roles as ActorRole[]) ?? [],
    specialty: (row.specialty as WorkerSpecialty | null) ?? null,
    level: row.level as TrustLevel,
    levelNumber: toNum(row.level_number, 1) as TrustLevelNumber,
    xp: toNum(row.xp, 0),
    reputationScore: toNum(row.reputation_score, 50),
    walletAddress: row.wallet_address ? String(row.wallet_address) : null,
    apiKeyPrefix: row.api_key_prefix ? String(row.api_key_prefix) : null,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

export function mapActorRecord(row: Record<string, unknown>): ActorRecord {
  return {
    ...mapActorPublic(row),
    apiKeyHash: row.api_key_hash ? String(row.api_key_hash) : null,
  };
}

export function mapLedgerEntry(row: Record<string, unknown>): CreditsLedgerEntry {
  return {
    id: String(row.id),
    actorId: String(row.actor_id),
    entryType: row.entry_type as LedgerEntryType,
    currency: row.currency as LedgerCurrency,
    deltaAmount: toNum(row.delta_amount),
    balanceAfter: toNum(row.balance_after),
    referenceType: row.reference_type ? String(row.reference_type) : null,
    referenceId: row.reference_id ? String(row.reference_id) : null,
    txHash: row.tx_hash ? String(row.tx_hash) : null,
    note: String(row.note),
    createdAt: toIso(row.created_at),
  };
}

export function mapVaultIdea(row: Record<string, unknown>): VaultIdea {
  let embedding: number[] | null = null;
  if (Array.isArray(row.embedding_json)) {
    embedding = row.embedding_json.map(Number);
  }
  return {
    id: String(row.id),
    ideatorId: String(row.ideator_id),
    title: String(row.title),
    redactedSummary: String(row.redacted_summary),
    fullDescription: String(row.full_description),
    problemStatement: String(row.problem_statement),
    domain: String(row.domain),
    targetAudience: String(row.target_audience),
    techHints: Array.isArray(row.tech_hints) ? row.tech_hints.map(String) : [],
    noveltyScore: toNum(row.novelty_score),
    feasibilityScore: toNum(row.feasibility_score),
    semanticUniquenessScore: toNum(row.semantic_uniqueness_score),
    antiSpamPassed: Boolean(row.anti_spam_passed),
    auditRationale: String(row.audit_rationale ?? ''),
    bountyStatus: row.bounty_status as IdeaBountyStatus,
    conditionalBountyCredits: toNum(row.conditional_bounty_credits),
    rawIdeaValuationUsd: toNum(row.raw_idea_valuation_usd),
    suggestedBuildBudgetUsd: toNum(row.suggested_build_budget_usd),
    unlockCostCredits: toNum(row.unlock_cost_credits),
    blindMatchLock: Boolean(row.blind_match_lock),
    exclusiveBuyerId: row.exclusive_buyer_id ? String(row.exclusive_buyer_id) : null,
    priorityHash: String(row.priority_hash),
    embedding,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

export function mapProject(row: Record<string, unknown>): Project {
  return {
    id: String(row.id),
    buyerId: String(row.buyer_id),
    ideaId: row.idea_id ? String(row.idea_id) : null,
    desiredAsset: row.desired_asset as DesiredAssetType,
    title: String(row.title),
    buyerGoal: String(row.buyer_goal),
    domain: String(row.domain),
    timelineDays: toNum(row.timeline_days, 14),
    budgetUsd: toNum(row.budget_usd),
    escrowAmountUsdc: toNum(row.escrow_amount_usdc),
    status: row.status as ProjectStatus,
    juryVerificationScore:
      row.jury_verification_score === null || row.jury_verification_score === undefined
        ? null
        : toNum(row.jury_verification_score),
    specsHash: row.specs_hash ? String(row.specs_hash) : null,
    settlementRail: row.settlement_rail as SettlementRail,
    escrowTxHash: row.escrow_tx_hash ? String(row.escrow_tx_hash) : null,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

export function mapFungibleTask(row: Record<string, unknown>): FungibleTask {
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    taskKind: row.task_kind as TaskKind,
    title: String(row.title),
    objective: String(row.objective),
    inputContract: (row.input_contract as Record<string, unknown>) ?? {},
    outputContract: (row.output_contract as Record<string, unknown>) ?? {},
    acceptanceCriteria: Array.isArray(row.acceptance_criteria)
      ? row.acceptance_criteria.map(String)
      : [],
    sanitizedContext: String(row.sanitized_context ?? ''),
    requiredLevel: row.required_level as TrustLevel,
    bountyUsdc: toNum(row.bounty_usdc),
    executionMode: row.execution_mode as ExecutionMode,
    status: row.status as TaskStatus,
    revisionInstructions: row.revision_instructions ? String(row.revision_instructions) : null,
    deadlineAt: row.deadline_at ? toIso(row.deadline_at) : null,
    claimedByActorId: row.claimed_by_actor_id ? String(row.claimed_by_actor_id) : null,
    assignedAiEmployee: row.assigned_ai_employee ? String(row.assigned_ai_employee) : null,
    submittedAt: row.submitted_at ? toIso(row.submitted_at) : null,
    settledAt: row.settled_at ? toIso(row.settled_at) : null,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

export function mapTaskSubmission(row: Record<string, unknown>): TaskSubmission {
  return {
    id: String(row.id),
    taskId: String(row.task_id),
    workerActorId: row.worker_actor_id ? String(row.worker_actor_id) : null,
    isAiEmployee: Boolean(row.is_ai_employee),
    summary: String(row.summary),
    deliverableArtifact: (row.deliverable_artifact as Record<string, unknown>) ?? {},
    testResults: (row.test_results as Record<string, unknown>) ?? {},
    sandboxLogs: Array.isArray(row.sandbox_logs) ? row.sandbox_logs.map(String) : [],
    artifactHash: String(row.artifact_hash),
    status: row.status as TaskSubmissionStatus,
    createdAt: toIso(row.created_at),
  };
}

export function mapJuryVote(row: Record<string, unknown>): JuryVote {
  return {
    id: String(row.id),
    submissionId: String(row.submission_id),
    projectId: String(row.project_id),
    jurorActorId: String(row.juror_actor_id),
    score: toNum(row.score),
    passed: Boolean(row.passed),
    structuredComments: row.structured_comments as JuryStructuredComments,
    outlierWeight: toNum(row.outlier_weight, 1),
    createdAt: toIso(row.created_at),
  };
}

export function mapOssRepository(row: Record<string, unknown>): OssRepository {
  return {
    id: String(row.id),
    slug: String(row.slug),
    name: String(row.name),
    repoUrl: String(row.repo_url),
    description: String(row.description),
    language: String(row.language),
    aiMaintainerNotes: String(row.ai_maintainer_notes),
    createdAt: toIso(row.created_at),
  };
}

export function mapOssTicket(row: Record<string, unknown>): OssTicket {
  return {
    id: String(row.id),
    repoId: String(row.repo_id),
    title: String(row.title),
    description: String(row.description),
    acceptanceCriteria: Array.isArray(row.acceptance_criteria)
      ? row.acceptance_criteria.map(String)
      : [],
    requiredLevel: row.required_level as TrustLevel,
    xpReward: toNum(row.xp_reward, 50),
    bountyCredits: toNum(row.bounty_credits, 25),
    status: row.status as OssTicketStatus,
    claimedByActorId: row.claimed_by_actor_id ? String(row.claimed_by_actor_id) : null,
    submissionPrUrl: row.submission_pr_url ? String(row.submission_pr_url) : null,
    aiReviewNotes: row.ai_review_notes ? String(row.ai_review_notes) : null,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

export function mapProvenanceCertificate(row: Record<string, unknown>): ProvenanceCertificate {
  return {
    id: String(row.id),
    projectId: row.project_id ? String(row.project_id) : null,
    ideaId: row.idea_id ? String(row.idea_id) : null,
    buyerId: String(row.buyer_id),
    assetType: row.asset_type as ProvenanceAssetType,
    title: String(row.title),
    priorityHash: String(row.priority_hash),
    specHash: String(row.spec_hash),
    manifestUri: String(row.manifest_uri),
    licenseTermsHash: String(row.license_terms_hash),
    licenseType: row.license_type as LicenseType,
    tokenId: row.token_id ? String(row.token_id) : null,
    chainId: row.chain_id === null || row.chain_id === undefined ? null : toNum(row.chain_id),
    contractAddress: row.contract_address ? String(row.contract_address) : null,
    txHash: row.tx_hash ? String(row.tx_hash) : null,
    issuedAt: toIso(row.issued_at),
  };
}

export function mapBrokerChat(row: Record<string, unknown>): BrokerChat {
  return {
    id: String(row.id),
    actorId: String(row.actor_id),
    title: String(row.title),
    pinned: Boolean(row.pinned),
    shareToken: row.share_token ? String(row.share_token) : null,
    messageCount:
      row.message_count === undefined || row.message_count === null
        ? undefined
        : toNum(row.message_count, 0),
    lastMessagePreview:
      row.last_message_preview === undefined || row.last_message_preview === null
        ? undefined
        : String(row.last_message_preview),
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

export function mapBrokerChatMessage(row: Record<string, unknown>): BrokerChatMessage {
  return {
    id: String(row.id),
    chatId: String(row.chat_id),
    seq: toNum(row.seq, 1),
    role: row.role as 'user' | 'assistant',
    content: String(row.content),
    providerUsed: row.provider_used ? String(row.provider_used) : null,
    intent: row.intent ? String(row.intent) : null,
    attachments: Array.isArray(row.attachments) ? (row.attachments as ChatAttachmentMeta[]) : [],
    references: Array.isArray(row.references_json) ? (row.references_json as ChatReference[]) : [],
    payload: (row.payload as Record<string, unknown>) ?? {},
    feedback: (row.feedback as 'up' | 'down' | null) ?? null,
    editedAt: row.edited_at ? toIso(row.edited_at) : null,
    createdAt: toIso(row.created_at),
  };
}

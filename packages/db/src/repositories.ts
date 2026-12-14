import crypto from 'node:crypto';
import {
  ActorKind,
  ActorPublic,
  ActorRole,
  BrokerChat,
  BrokerChatMessage,
  ChatAttachmentMeta,
  ChatReference,
  CleanRoomTaskPacket,
  CreditsLedgerEntry,
  DesiredAssetType,
  ExecutionMode,
  FungibleTask,
  IdeaBountyStatus,
  JuryConsensus,
  JuryStructuredComments,
  JuryVote,
  LEVEL_MIN_XP,
  LedgerCurrency,
  LedgerEntryType,
  LicenseType,
  OssRepository,
  OssTicket,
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
  VaultIdea,
  WorkerSpecialty,
  levelToNumber,
  numberToLevel,
  sanitizeTaskToCleanRoomPacket,
} from '@brokerforge/shared';
import {
  computeSha256Hex,
  computeTextEmbedding128,
  formatPgVector,
  hashApiKey,
  query,
  withTransaction,
} from './client.js';
import {
  mapActorPublic,
  mapBrokerChat,
  mapBrokerChatMessage,
  mapFungibleTask,
  mapJuryVote,
  mapLedgerEntry,
  mapOssRepository,
  mapOssTicket,
  mapProject,
  mapProvenanceCertificate,
  mapTaskSubmission,
  mapVaultIdea,
} from './mappers.js';

export const actorsRepo = {
  async list(role?: ActorRole): Promise<ActorPublic[]> {
    const res = role
      ? await query('SELECT * FROM actors WHERE $1 = ANY(roles) ORDER BY created_at ASC, id ASC', [role])
      : await query('SELECT * FROM actors ORDER BY created_at ASC, id ASC');
    return res.rows.map(mapActorPublic);
  },

  async getById(id: string): Promise<ActorPublic | null> {
    const res = await query('SELECT * FROM actors WHERE id = $1', [id]);
    return res.rows[0] ? mapActorPublic(res.rows[0]) : null;
  },

  async getByHandle(handle: string): Promise<ActorPublic | null> {
    const res = await query('SELECT * FROM actors WHERE handle = $1', [handle]);
    return res.rows[0] ? mapActorPublic(res.rows[0]) : null;
  },

  async getByApiKey(rawKey: string): Promise<ActorPublic | null> {
    const hashed = hashApiKey(rawKey);
    const res = await query('SELECT * FROM actors WHERE api_key_hash = $1', [hashed]);
    return res.rows[0] ? mapActorPublic(res.rows[0]) : null;
  },

  async create(input: {
    id?: string;
    handle: string;
    displayName: string;
    actorKind: ActorKind;
    roles: ActorRole[];
    specialty?: WorkerSpecialty | null;
    level?: TrustLevel;
    xp?: number;
    reputationScore?: number;
    walletAddress?: string | null;
    rawApiKey?: string;
  }): Promise<{ actor: ActorPublic; rawApiKey: string }> {
    const rawApiKey =
      input.rawApiKey ?? `bf_${input.actorKind === 'ai_agent' ? 'agent' : 'human'}_${crypto.randomBytes(16).toString('hex')}`;
    const apiKeyPrefix = rawApiKey.slice(0, 14);
    const apiKeyHash = hashApiKey(rawApiKey);
    const level = input.level ?? 'L1';
    const levelNumber = levelToNumber(level);
    const xp = input.xp ?? LEVEL_MIN_XP[level];

    const res = await query(
      `INSERT INTO actors (
        id, handle, display_name, actor_kind, roles, specialty,
        level, level_number, xp, reputation_score, wallet_address,
        api_key_prefix, api_key_hash
      ) VALUES (
        COALESCE($1::uuid, gen_random_uuid()), $2, $3, $4, $5, $6,
        $7, $8, $9, $10, $11, $12, $13
      ) RETURNING *`,
      [
        input.id ?? null,
        input.handle,
        input.displayName,
        input.actorKind,
        input.roles,
        input.specialty ?? null,
        level,
        levelNumber,
        xp,
        input.reputationScore ?? 65,
        input.walletAddress ?? null,
        apiKeyPrefix,
        apiKeyHash,
      ]
    );
    return { actor: mapActorPublic(res.rows[0]), rawApiKey };
  },

  async rotateApiKey(actorId: string): Promise<{ actor: ActorPublic; rawApiKey: string }> {
    const existing = await this.getById(actorId);
    if (!existing) throw new Error(`Actor not found: ${actorId}`);
    const rawApiKey = `bf_${existing.actorKind === 'ai_agent' ? 'agent' : 'human'}_${crypto.randomBytes(18).toString('hex')}`;
    const res = await query(
      `UPDATE actors
       SET api_key_prefix = $2, api_key_hash = $3, updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [actorId, rawApiKey.slice(0, 14), hashApiKey(rawApiKey)]
    );
    return { actor: mapActorPublic(res.rows[0]), rawApiKey };
  },

  async awardXpAndLevel(actorId: string, deltaXp: number, reputationBoost = 0): Promise<ActorPublic> {
    return withTransaction(async (client) => {
      const cur = await client.query('SELECT * FROM actors WHERE id = $1 FOR UPDATE', [actorId]);
      if (!cur.rows[0]) throw new Error(`Actor not found: ${actorId}`);
      const nextXp = Math.max(0, Number(cur.rows[0].xp) + deltaXp);
      let nextLevelNum = 1;
      if (nextXp >= LEVEL_MIN_XP.L5) nextLevelNum = 5;
      else if (nextXp >= LEVEL_MIN_XP.L4) nextLevelNum = 4;
      else if (nextXp >= LEVEL_MIN_XP.L3) nextLevelNum = 3;
      else if (nextXp >= LEVEL_MIN_XP.L2) nextLevelNum = 2;

      const finalLevelNum = Math.max(Number(cur.rows[0].level_number), nextLevelNum);
      const nextLevel = numberToLevel(finalLevelNum);
      const nextRep = Math.min(100, Math.max(0, Number(cur.rows[0].reputation_score) + reputationBoost));

      const updated = await client.query(
        `UPDATE actors
         SET xp = $2, level = $3, level_number = $4, reputation_score = $5, updated_at = NOW()
         WHERE id = $1
         RETURNING *`,
        [actorId, nextXp, nextLevel, finalLevelNum, nextRep]
      );
      return mapActorPublic(updated.rows[0]);
    });
  },
};

export const ledgerRepo = {
  async getBalance(actorId: string, currency: LedgerCurrency): Promise<number> {
    const res = await query<{ balance_after: string }>(
      `SELECT balance_after
       FROM credits_ledger
       WHERE actor_id = $1 AND currency = $2
       ORDER BY created_at DESC, id DESC
       LIMIT 1`,
      [actorId, currency]
    );
    return res.rows[0] ? Number(res.rows[0].balance_after) : 0;
  },

  async listForActor(actorId: string, limit = 50): Promise<CreditsLedgerEntry[]> {
    const res = await query(
      `SELECT * FROM credits_ledger
       WHERE actor_id = $1
       ORDER BY created_at DESC, id DESC
       LIMIT $2`,
      [actorId, limit]
    );
    return res.rows.map(mapLedgerEntry);
  },

  async recordEntry(input: {
    id?: string;
    actorId: string;
    entryType: LedgerEntryType;
    currency: LedgerCurrency;
    deltaAmount: number;
    referenceType?: string | null;
    referenceId?: string | null;
    txHash?: string | null;
    note: string;
    allowNegativeBalance?: boolean;
  }): Promise<CreditsLedgerEntry> {
    return withTransaction(async (client) => {
      // Lock the actor row to serialize concurrent balance mutations per actor
      const actorRes = await client.query('SELECT id FROM actors WHERE id = $1 FOR UPDATE', [
        input.actorId,
      ]);
      if (!actorRes.rows[0]) {
        throw new Error(`Actor not found for ledger entry: ${input.actorId}`);
      }

      const balRes = await client.query<{ balance_after: string }>(
        `SELECT balance_after
         FROM credits_ledger
         WHERE actor_id = $1 AND currency = $2
         ORDER BY created_at DESC, id DESC
         LIMIT 1`,
        [input.actorId, input.currency]
      );
      const currentBalance = balRes.rows[0] ? Number(balRes.rows[0].balance_after) : 0;
      const nextBalance = Number((currentBalance + input.deltaAmount).toFixed(6));

      if (!input.allowNegativeBalance && nextBalance < 0) {
        throw new Error(
          `Insufficient ${input.currency} balance for actor ${input.actorId}: current=${currentBalance}, delta=${input.deltaAmount}`
        );
      }

      const insertRes = await client.query(
        `INSERT INTO credits_ledger (
          id, actor_id, entry_type, currency, delta_amount, balance_after,
          reference_type, reference_id, tx_hash, note
        ) VALUES (
          COALESCE($1::uuid, gen_random_uuid()), $2, $3, $4, $5, $6,
          $7, $8, $9, $10
        ) RETURNING *`,
        [
          input.id ?? null,
          input.actorId,
          input.entryType,
          input.currency,
          input.deltaAmount,
          nextBalance,
          input.referenceType ?? null,
          input.referenceId ?? null,
          input.txHash ?? null,
          input.note,
        ]
      );
      return mapLedgerEntry(insertRes.rows[0]);
    });
  },
};

export const ideasRepo = {
  async list(filters?: { domain?: string; status?: IdeaBountyStatus }): Promise<VaultIdea[]> {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filters?.domain) {
      params.push(filters.domain);
      clauses.push(`LOWER(domain) = LOWER($${params.length})`);
    }
    if (filters?.status) {
      params.push(filters.status);
      clauses.push(`bounty_status = $${params.length}`);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const res = await query(`SELECT * FROM vault_ideas ${where} ORDER BY created_at DESC, id DESC`, params);
    return res.rows.map(mapVaultIdea);
  },

  async getById(id: string): Promise<VaultIdea | null> {
    const res = await query('SELECT * FROM vault_ideas WHERE id = $1', [id]);
    return res.rows[0] ? mapVaultIdea(res.rows[0]) : null;
  },

  async create(input: {
    id?: string;
    ideatorId: string;
    title: string;
    redactedSummary: string;
    fullDescription: string;
    problemStatement: string;
    domain: string;
    targetAudience: string;
    techHints: string[];
    noveltyScore: number;
    feasibilityScore: number;
    semanticUniquenessScore: number;
    antiSpamPassed: boolean;
    auditRationale: string;
    bountyStatus: IdeaBountyStatus;
    conditionalBountyCredits: number;
    rawIdeaValuationUsd: number;
    suggestedBuildBudgetUsd: number;
    unlockCostCredits?: number;
    embedding?: number[];
  }): Promise<VaultIdea> {
    const embedding =
      input.embedding ??
      computeTextEmbedding128(`${input.title} ${input.problemStatement} ${input.fullDescription}`);
    const priorityHash = computeSha256Hex(
      JSON.stringify({
        ideatorId: input.ideatorId,
        title: input.title,
        problemStatement: input.problemStatement,
        fullDescription: input.fullDescription,
      })
    );

    const res = await query(
      `INSERT INTO vault_ideas (
        id, ideator_id, title, redacted_summary, full_description, problem_statement,
        domain, target_audience, tech_hints, novelty_score, feasibility_score,
        semantic_uniqueness_score, anti_spam_passed, audit_rationale, bounty_status,
        conditional_bounty_credits, raw_idea_valuation_usd, suggested_build_budget_usd,
        unlock_cost_credits, blind_match_lock, priority_hash, embedding, embedding_json
      ) VALUES (
        COALESCE($1::uuid, gen_random_uuid()), $2, $3, $4, $5, $6,
        $7, $8, $9, $10, $11,
        $12, $13, $14, $15,
        $16, $17, $18,
        $19, FALSE, $20, $21::vector, $22::jsonb
      ) RETURNING *`,
      [
        input.id ?? null,
        input.ideatorId,
        input.title,
        input.redactedSummary,
        input.fullDescription,
        input.problemStatement,
        input.domain,
        input.targetAudience,
        input.techHints,
        input.noveltyScore,
        input.feasibilityScore,
        input.semanticUniquenessScore,
        input.antiSpamPassed,
        input.auditRationale,
        input.bountyStatus,
        input.conditionalBountyCredits,
        input.rawIdeaValuationUsd,
        input.suggestedBuildBudgetUsd,
        input.unlockCostCredits ?? 50,
        priorityHash,
        formatPgVector(embedding),
        JSON.stringify(embedding),
      ]
    );
    return mapVaultIdea(res.rows[0]);
  },

  async findSimilarByEmbedding(
    textOrEmbedding: string | number[],
    limit = 5
  ): Promise<Array<{ idea: VaultIdea; similarity: number }>> {
    const vec =
      typeof textOrEmbedding === 'string' ? computeTextEmbedding128(textOrEmbedding) : textOrEmbedding;
    const res = await query(
      `SELECT *, (1 - (embedding <=> $1::vector)) AS cosine_similarity
       FROM vault_ideas
       WHERE embedding IS NOT NULL
       ORDER BY embedding <=> $1::vector ASC, id ASC
       LIMIT $2`,
      [formatPgVector(vec), limit]
    );
    return res.rows.map((row) => ({
      idea: mapVaultIdea(row),
      similarity: Math.max(0, Math.min(1, Number(row.cosine_similarity ?? 0))),
    }));
  },

  async unlockForBuyer(input: {
    ideaId: string;
    buyerId: string;
    exclusiveLock: boolean;
  }): Promise<{ idea: VaultIdea; creditsSpent: number; remainingCredits: number }> {
    return withTransaction(async (client) => {
      const ideaRes = await client.query('SELECT * FROM vault_ideas WHERE id = $1 FOR UPDATE', [
        input.ideaId,
      ]);
      if (!ideaRes.rows[0]) throw new Error(`Idea not found: ${input.ideaId}`);
      const idea = mapVaultIdea(ideaRes.rows[0]);

      if (idea.exclusiveBuyerId && idea.exclusiveBuyerId !== input.buyerId) {
        throw new Error(`Idea ${input.ideaId} is exclusively locked by another buyer`);
      }

      const existingUnlock = await client.query(
        'SELECT * FROM idea_unlocks WHERE idea_id = $1 AND buyer_id = $2',
        [input.ideaId, input.buyerId]
      );

      let creditsSpent = 0;
      if (!existingUnlock.rows[0]) {
        creditsSpent = idea.unlockCostCredits;
        const actorRes = await client.query('SELECT id FROM actors WHERE id = $1 FOR UPDATE', [
          input.buyerId,
        ]);
        if (!actorRes.rows[0]) throw new Error(`Buyer not found: ${input.buyerId}`);

        const balRes = await client.query<{ balance_after: string }>(
          `SELECT balance_after FROM credits_ledger
           WHERE actor_id = $1 AND currency = 'CREDITS'
           ORDER BY created_at DESC, id DESC LIMIT 1`,
          [input.buyerId]
        );
        const bal = balRes.rows[0] ? Number(balRes.rows[0].balance_after) : 0;
        if (bal < creditsSpent) {
          throw new Error(`Insufficient CREDITS (${bal}) to unlock idea (cost ${creditsSpent})`);
        }
        const nextBal = bal - creditsSpent;
        await client.query(
          `INSERT INTO credits_ledger (
            actor_id, entry_type, currency, delta_amount, balance_after,
            reference_type, reference_id, note
          ) VALUES ($1, 'idea_unlock_spend', 'CREDITS', $2, $3, 'vault_idea', $4, $5)`,
          [
            input.buyerId,
            -creditsSpent,
            nextBal,
            input.ideaId,
            `Unlocked blind match for idea ${input.ideaId}`,
          ]
        );
        await client.query(
          `INSERT INTO idea_unlocks (idea_id, buyer_id, credits_spent, exclusive_lock)
           VALUES ($1, $2, $3, $4)`,
          [input.ideaId, input.buyerId, creditsSpent, input.exclusiveLock]
        );
      }

      const nextStatus: IdeaBountyStatus = input.exclusiveLock
        ? 'vault_locked_exclusive'
        : 'unlocked_by_buyer';
      const updatedIdeaRes = await client.query(
        `UPDATE vault_ideas
         SET blind_match_lock = TRUE,
             bounty_status = $2,
             exclusive_buyer_id = CASE WHEN $3 THEN $4 ELSE exclusive_buyer_id END,
             updated_at = NOW()
         WHERE id = $1
         RETURNING *`,
        [input.ideaId, nextStatus, input.exclusiveLock, input.buyerId]
      );

      const finalBalRes = await client.query<{ balance_after: string }>(
        `SELECT balance_after FROM credits_ledger
         WHERE actor_id = $1 AND currency = 'CREDITS'
         ORDER BY created_at DESC, id DESC LIMIT 1`,
        [input.buyerId]
      );
      const remainingCredits = finalBalRes.rows[0] ? Number(finalBalRes.rows[0].balance_after) : 0;

      return {
        idea: mapVaultIdea(updatedIdeaRes.rows[0]),
        creditsSpent,
        remainingCredits,
      };
    });
  },

  async updateByIdeator(
    id: string,
    ideatorId: string,
    patch: {
      title: string;
      redactedSummary: string;
      fullDescription: string;
      problemStatement: string;
      domain: string;
      targetAudience: string;
      techHints: string[];
      noveltyScore: number;
      feasibilityScore: number;
      semanticUniquenessScore: number;
      antiSpamPassed: boolean;
      auditRationale: string;
      bountyStatus: IdeaBountyStatus;
      conditionalBountyCredits: number;
      rawIdeaValuationUsd: number;
      suggestedBuildBudgetUsd: number;
      unlockCostCredits: number;
      embedding: number[];
    }
  ): Promise<VaultIdea> {
    const priorityHash = computeSha256Hex(
      JSON.stringify({
        ideatorId,
        title: patch.title,
        problemStatement: patch.problemStatement,
        fullDescription: patch.fullDescription,
      })
    );
    const res = await query(
      `UPDATE vault_ideas
       SET title = $3,
           redacted_summary = $4,
           full_description = $5,
           problem_statement = $6,
           domain = $7,
           target_audience = $8,
           tech_hints = $9,
           novelty_score = $10,
           feasibility_score = $11,
           semantic_uniqueness_score = $12,
           anti_spam_passed = $13,
           audit_rationale = $14,
           bounty_status = $15,
           conditional_bounty_credits = $16,
           raw_idea_valuation_usd = $17,
           suggested_build_budget_usd = $18,
           unlock_cost_credits = $19,
           priority_hash = $20,
           embedding = $21::vector,
           embedding_json = $22::jsonb,
           updated_at = NOW()
       WHERE id = $1 AND ideator_id = $2
       RETURNING *`,
      [
        id,
        ideatorId,
        patch.title,
        patch.redactedSummary,
        patch.fullDescription,
        patch.problemStatement,
        patch.domain,
        patch.targetAudience,
        patch.techHints,
        patch.noveltyScore,
        patch.feasibilityScore,
        patch.semanticUniquenessScore,
        patch.antiSpamPassed,
        patch.auditRationale,
        patch.bountyStatus,
        patch.conditionalBountyCredits,
        patch.rawIdeaValuationUsd,
        patch.suggestedBuildBudgetUsd,
        patch.unlockCostCredits,
        priorityHash,
        formatPgVector(patch.embedding),
        JSON.stringify(patch.embedding),
      ]
    );
    if (!res.rows[0]) throw new Error(`Idea not found or unauthorized: ${id}`);
    return mapVaultIdea(res.rows[0]);
  },

  async deleteUnclaimedByIdeator(id: string, ideatorId: string): Promise<void> {
    await withTransaction(async (client) => {
      const unlockRes = await client.query('SELECT id FROM idea_unlocks WHERE idea_id = $1 LIMIT 1', [
        id,
      ]);
      if (unlockRes.rows.length > 0) {
        throw new Error('Cannot withdraw an idea already unlocked by a buyer');
      }
      const delRes = await client.query(
        `DELETE FROM vault_ideas
         WHERE id = $1 AND ideator_id = $2 AND bounty_status NOT IN ('unlocked_by_buyer', 'vault_locked_exclusive')
         RETURNING id`,
        [id, ideatorId]
      );
      if (!delRes.rows[0]) {
        throw new Error('Idea cannot be deleted (already unlocked or not owned by ideator)');
      }
    });
  },
};

export const projectsRepo = {
  async list(buyerId?: string): Promise<Project[]> {
    const res = buyerId
      ? await query('SELECT * FROM projects WHERE buyer_id = $1 ORDER BY created_at DESC, id DESC', [buyerId])
      : await query('SELECT * FROM projects ORDER BY created_at DESC, id DESC');
    return res.rows.map(mapProject);
  },

  async getById(id: string): Promise<Project | null> {
    const res = await query('SELECT * FROM projects WHERE id = $1', [id]);
    return res.rows[0] ? mapProject(res.rows[0]) : null;
  },

  async create(input: {
    id?: string;
    buyerId: string;
    ideaId?: string | null;
    desiredAsset: DesiredAssetType;
    title: string;
    buyerGoal: string;
    domain: string;
    timelineDays: number;
    budgetUsd: number;
    escrowAmountUsdc?: number;
    status?: ProjectStatus;
    settlementRail?: SettlementRail;
    escrowTxHash?: string | null;
  }): Promise<Project> {
    const specsHash = computeSha256Hex(
      JSON.stringify({
        title: input.title,
        buyerGoal: input.buyerGoal,
        domain: input.domain,
        desiredAsset: input.desiredAsset,
      })
    );
    const res = await query(
      `INSERT INTO projects (
        id, buyer_id, idea_id, desired_asset, title, buyer_goal, domain,
        timeline_days, budget_usd, escrow_amount_usdc, status, specs_hash,
        settlement_rail, escrow_tx_hash
      ) VALUES (
        COALESCE($1::uuid, gen_random_uuid()), $2, $3, $4, $5, $6, $7,
        $8, $9, $10, $11, $12, $13, $14
      ) RETURNING *`,
      [
        input.id ?? null,
        input.buyerId,
        input.ideaId ?? null,
        input.desiredAsset,
        input.title,
        input.buyerGoal,
        input.domain,
        input.timelineDays,
        input.budgetUsd,
        input.escrowAmountUsdc ?? input.budgetUsd,
        input.status ?? 'matched',
        specsHash,
        input.settlementRail ?? 'offchain_credits',
        input.escrowTxHash ?? null,
      ]
    );
    return mapProject(res.rows[0]);
  },

  async updateStatus(
    id: string,
    patch: {
      status?: ProjectStatus;
      juryVerificationScore?: number | null;
      escrowTxHash?: string | null;
      settlementRail?: SettlementRail;
      escrowAmountUsdc?: number;
    }
  ): Promise<Project> {
    const res = await query(
      `UPDATE projects
       SET status = COALESCE($2, status),
           jury_verification_score = COALESCE($3, jury_verification_score),
           escrow_tx_hash = COALESCE($4, escrow_tx_hash),
           settlement_rail = COALESCE($5, settlement_rail),
           escrow_amount_usdc = COALESCE($6, escrow_amount_usdc),
           updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [
        id,
        patch.status ?? null,
        patch.juryVerificationScore ?? null,
        patch.escrowTxHash ?? null,
        patch.settlementRail ?? null,
        patch.escrowAmountUsdc ?? null,
      ]
    );
    if (!res.rows[0]) throw new Error(`Project not found: ${id}`);
    return mapProject(res.rows[0]);
  },
};

export const tasksRepo = {
  /**
   * Returns sanitized clean-room packets ONLY.
   * Strips claimedByActorId and all peer worker / buyer / ideator metadata.
   */
  async listOpenCleanRoomPackets(filters?: {
    taskKind?: TaskKind;
    maxLevel?: TrustLevel;
    status?: TaskStatus;
  }): Promise<CleanRoomTaskPacket[]> {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filters?.taskKind) {
      params.push(filters.taskKind);
      clauses.push(`task_kind = $${params.length}`);
    }
    if (filters?.status) {
      params.push(filters.status);
      clauses.push(`status = $${params.length}`);
    } else {
      clauses.push(`status IN ('open', 'revision_requested')`);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const res = await query(`SELECT * FROM fungible_tasks ${where} ORDER BY created_at DESC, id DESC`, params);

    const maxLevelNum = filters?.maxLevel ? levelToNumber(filters.maxLevel) : 5;
    return res.rows
      .map(mapFungibleTask)
      .filter((t) => levelToNumber(t.requiredLevel) <= maxLevelNum)
      .map((t) => sanitizeTaskToCleanRoomPacket(t));
  },

  async listByProject(projectId: string): Promise<FungibleTask[]> {
    const res = await query(
      'SELECT * FROM fungible_tasks WHERE project_id = $1 ORDER BY created_at ASC, id ASC',
      [projectId]
    );
    return res.rows.map(mapFungibleTask);
  },

  async getById(id: string): Promise<FungibleTask | null> {
    const res = await query('SELECT * FROM fungible_tasks WHERE id = $1', [id]);
    return res.rows[0] ? mapFungibleTask(res.rows[0]) : null;
  },

  async createMany(
    tasks: Array<{
      id?: string;
      projectId: string;
      taskKind: TaskKind;
      title: string;
      objective: string;
      inputContract: Record<string, unknown>;
      outputContract: Record<string, unknown>;
      acceptanceCriteria: string[];
      sanitizedContext: string;
      requiredLevel: TrustLevel;
      bountyUsdc: number;
      executionMode: ExecutionMode;
      status?: TaskStatus;
      assignedAiEmployee?: string | null;
      deadlineAt?: string | null;
    }>
  ): Promise<FungibleTask[]> {
    const created: FungibleTask[] = [];
    for (const t of tasks) {
      const res = await query(
        `INSERT INTO fungible_tasks (
          id, project_id, task_kind, title, objective, input_contract, output_contract,
          acceptance_criteria, sanitized_context, required_level, bounty_usdc,
          execution_mode, status, assigned_ai_employee, deadline_at
        ) VALUES (
          COALESCE($1::uuid, gen_random_uuid()), $2, $3, $4, $5, $6::jsonb, $7::jsonb,
          $8::jsonb, $9, $10, $11, $12, $13, $14, $15
        ) RETURNING *`,
        [
          t.id ?? null,
          t.projectId,
          t.taskKind,
          t.title,
          t.objective,
          JSON.stringify(t.inputContract),
          JSON.stringify(t.outputContract),
          JSON.stringify(t.acceptanceCriteria),
          t.sanitizedContext,
          t.requiredLevel,
          t.bountyUsdc,
          t.executionMode,
          t.status ?? 'open',
          t.assignedAiEmployee ?? null,
          t.deadlineAt ?? null,
        ]
      );
      created.push(mapFungibleTask(res.rows[0]));
    }
    return created;
  },

  async claimTask(taskId: string, actorId: string): Promise<CleanRoomTaskPacket> {
    return withTransaction(async (client) => {
      const actorRes = await client.query('SELECT * FROM actors WHERE id = $1', [actorId]);
      if (!actorRes.rows[0]) throw new Error(`Worker actor not found: ${actorId}`);
      const actor = mapActorPublic(actorRes.rows[0]);

      const taskRes = await client.query('SELECT * FROM fungible_tasks WHERE id = $1 FOR UPDATE', [
        taskId,
      ]);
      if (!taskRes.rows[0]) throw new Error(`Task not found: ${taskId}`);
      const task = mapFungibleTask(taskRes.rows[0]);

      if (task.status !== 'open' && task.status !== 'revision_requested') {
        throw new Error(`Task ${taskId} is not claimable (status=${task.status})`);
      }
      if (actor.levelNumber < levelToNumber(task.requiredLevel)) {
        throw new Error(
          `Actor level ${actor.level} is below required level ${task.requiredLevel} (complete L1 OSS/Jury to level up)`
        );
      }

      const updated = await client.query(
        `UPDATE fungible_tasks
         SET status = 'claimed', claimed_by_actor_id = $2, updated_at = NOW()
         WHERE id = $1
         RETURNING *`,
        [taskId, actorId]
      );
      return sanitizeTaskToCleanRoomPacket(mapFungibleTask(updated.rows[0]));
    });
  },

  async requestRevision(taskId: string, revisionInstructions: string): Promise<FungibleTask> {
    const res = await query(
      `UPDATE fungible_tasks
       SET status = 'revision_requested', revision_instructions = $2, updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [taskId, revisionInstructions]
    );
    if (!res.rows[0]) throw new Error(`Task not found: ${taskId}`);
    return mapFungibleTask(res.rows[0]);
  },

  async markApprovedAndSettled(taskId: string, settle = true): Promise<FungibleTask> {
    const res = await query(
      `UPDATE fungible_tasks
       SET status = $2,
           settled_at = CASE WHEN $3 THEN NOW() ELSE settled_at END,
           updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [taskId, settle ? 'settled' : 'approved', settle]
    );
    if (!res.rows[0]) throw new Error(`Task not found: ${taskId}`);
    return mapFungibleTask(res.rows[0]);
  },

  async releaseTask(taskId: string, actorId: string): Promise<CleanRoomTaskPacket> {
    const res = await query(
      `UPDATE fungible_tasks
       SET status = CASE WHEN revision_instructions IS NOT NULL THEN 'revision_requested' ELSE 'open' END,
           claimed_by_actor_id = NULL,
           updated_at = NOW()
       WHERE id = $1 AND claimed_by_actor_id = $2 AND status IN ('claimed', 'revision_requested')
       RETURNING *`,
      [taskId, actorId]
    );
    if (!res.rows[0]) {
      throw new Error('Task cannot be released (not claimed by this actor or already in review)');
    }
    return sanitizeTaskToCleanRoomPacket(mapFungibleTask(res.rows[0]));
  },
};

export const submissionsRepo = {
  async listPendingJury(statusFilter?: string): Promise<TaskSubmission[]> {
    const res =
      statusFilter === 'all'
        ? await query('SELECT * FROM task_submissions ORDER BY created_at DESC, id DESC')
        : statusFilter && ['submitted', 'in_jury', 'revision_requested', 'approved', 'rejected'].includes(statusFilter)
          ? await query(
              'SELECT * FROM task_submissions WHERE status = $1 ORDER BY created_at DESC, id DESC',
              [statusFilter]
            )
          : await query(
              `SELECT * FROM task_submissions
               WHERE status IN ('submitted', 'in_jury')
               ORDER BY created_at DESC, id DESC`
            );
    return res.rows.map(mapTaskSubmission);
  },

  async listByTask(taskId: string): Promise<TaskSubmission[]> {
    const res = await query(
      'SELECT * FROM task_submissions WHERE task_id = $1 ORDER BY created_at DESC, id DESC',
      [taskId]
    );
    return res.rows.map(mapTaskSubmission);
  },

  async getById(id: string): Promise<TaskSubmission | null> {
    const res = await query('SELECT * FROM task_submissions WHERE id = $1', [id]);
    return res.rows[0] ? mapTaskSubmission(res.rows[0]) : null;
  },

  async create(input: {
    id?: string;
    taskId: string;
    workerActorId: string | null;
    isAiEmployee: boolean;
    summary: string;
    deliverableArtifact: Record<string, unknown>;
    testResults: Record<string, unknown>;
    sandboxLogs: string[];
    status?: TaskSubmissionStatus;
  }): Promise<TaskSubmission> {
    const artifactHash = computeSha256Hex(
      JSON.stringify({
        taskId: input.taskId,
        summary: input.summary,
        deliverableArtifact: input.deliverableArtifact,
      })
    );
    return withTransaction(async (client) => {
      const res = await client.query(
        `INSERT INTO task_submissions (
          id, task_id, worker_actor_id, is_ai_employee, summary,
          deliverable_artifact, test_results, sandbox_logs, artifact_hash, status
        ) VALUES (
          COALESCE($1::uuid, gen_random_uuid()), $2, $3, $4, $5,
          $6::jsonb, $7::jsonb, $8::jsonb, $9, $10
        ) RETURNING *`,
        [
          input.id ?? null,
          input.taskId,
          input.workerActorId,
          input.isAiEmployee,
          input.summary,
          JSON.stringify(input.deliverableArtifact),
          JSON.stringify(input.testResults),
          JSON.stringify(input.sandboxLogs),
          artifactHash,
          input.status ?? 'in_jury',
        ]
      );
      await client.query(
        `UPDATE fungible_tasks
         SET status = 'in_review', submitted_at = NOW(), updated_at = NOW()
         WHERE id = $1`,
        [input.taskId]
      );
      return mapTaskSubmission(res.rows[0]);
    });
  },

  async updateStatus(id: string, status: TaskSubmissionStatus): Promise<TaskSubmission> {
    const res = await query(
      'UPDATE task_submissions SET status = $2 WHERE id = $1 RETURNING *',
      [id, status]
    );
    if (!res.rows[0]) throw new Error(`Submission not found: ${id}`);
    return mapTaskSubmission(res.rows[0]);
  },
};

export const juryRepo = {
  async listVotesForSubmission(submissionId: string): Promise<JuryVote[]> {
    const res = await query(
      'SELECT * FROM jury_votes WHERE submission_id = $1 ORDER BY created_at ASC, id ASC',
      [submissionId]
    );
    return res.rows.map(mapJuryVote);
  },

  async castVote(input: {
    id?: string;
    submissionId: string;
    projectId: string;
    jurorActorId: string;
    score: number;
    passed: boolean;
    structuredComments: JuryStructuredComments;
    outlierWeight?: number;
  }): Promise<JuryVote> {
    const res = await query(
      `INSERT INTO jury_votes (
        id, submission_id, project_id, juror_actor_id, score, passed,
        structured_comments, outlier_weight
      ) VALUES (
        COALESCE($1::uuid, gen_random_uuid()), $2, $3, $4, $5, $6,
        $7::jsonb, $8
      )
      ON CONFLICT (submission_id, juror_actor_id)
      DO UPDATE SET score = EXCLUDED.score, passed = EXCLUDED.passed, structured_comments = EXCLUDED.structured_comments
      RETURNING *`,
      [
        input.id ?? null,
        input.submissionId,
        input.projectId,
        input.jurorActorId,
        input.score,
        input.passed,
        JSON.stringify(input.structuredComments),
        input.outlierWeight ?? 1.0,
      ]
    );
    return mapJuryVote(res.rows[0]);
  },

  async computeConsensus(submissionId: string, projectId: string): Promise<JuryConsensus> {
    const votes = await this.listVotesForSubmission(submissionId);
    if (votes.length === 0) {
      return {
        submissionId,
        projectId,
        weightedScore: 0,
        voteCount: 0,
        passed: false,
        synthesizedRevisionTicket: null,
        cleanRoomRevisionPrompt: null,
        outlierJurorIds: [],
      };
    }

    const sortedScores = votes.map((v) => v.score).sort((a, b) => a - b);
    const median = sortedScores[Math.floor(sortedScores.length / 2)];
    const outlierJurorIds: string[] = [];
    let weightSum = 0;
    let scoreSum = 0;

    for (const v of votes) {
      const diff = Math.abs(v.score - median);
      const effectiveWeight = votes.length >= 3 && diff > 25 ? 0.25 : v.outlierWeight;
      if (effectiveWeight < 0.5) outlierJurorIds.push(v.jurorActorId);
      weightSum += effectiveWeight;
      scoreSum += v.score * effectiveWeight;
    }

    const weightedScore = Number((scoreSum / (weightSum || 1)).toFixed(2));
    const passed = weightedScore >= 75;
    const requested = votes.flatMap((v) => v.structuredComments.requestedChanges).filter(Boolean);
    const defects = votes.flatMap((v) => v.structuredComments.defects).filter(Boolean);
    const allFixes = [...new Set([...defects, ...requested])];

    return {
      submissionId,
      projectId,
      weightedScore,
      voteCount: votes.length,
      passed,
      synthesizedRevisionTicket:
        !passed && allFixes.length > 0 ? `Address jury findings: ${allFixes.join('; ')}` : null,
      cleanRoomRevisionPrompt:
        !passed && allFixes.length > 0
          ? `Revise deliverable to satisfy clean-room criteria: ${allFixes.join(' | ')}`
          : null,
      outlierJurorIds,
    };
  },
};

export const ossRepo = {
  async listRepositories(): Promise<OssRepository[]> {
    const res = await query('SELECT * FROM oss_repositories ORDER BY created_at ASC, id ASC');
    return res.rows.map(mapOssRepository);
  },

  async listTickets(repoId?: string): Promise<OssTicket[]> {
    const res = repoId
      ? await query('SELECT * FROM oss_tickets WHERE repo_id = $1 ORDER BY created_at ASC, id ASC', [repoId])
      : await query('SELECT * FROM oss_tickets ORDER BY created_at ASC, id ASC');
    return res.rows.map(mapOssTicket);
  },

  async claimTicket(ticketId: string, actorId: string): Promise<OssTicket> {
    const res = await query(
      `UPDATE oss_tickets
       SET status = 'claimed', claimed_by_actor_id = $2, updated_at = NOW()
       WHERE id = $1 AND status = 'open'
       RETURNING *`,
      [ticketId, actorId]
    );
    if (!res.rows[0]) throw new Error(`OSS ticket ${ticketId} is not open or not found`);
    return mapOssTicket(res.rows[0]);
  },

  async releaseTicket(ticketId: string, actorId: string): Promise<OssTicket> {
    const res = await query(
      `UPDATE oss_tickets
       SET status = 'open', claimed_by_actor_id = NULL, updated_at = NOW()
       WHERE id = $1 AND claimed_by_actor_id = $2 AND status = 'claimed'
       RETURNING *`,
      [ticketId, actorId]
    );
    if (!res.rows[0]) throw new Error(`OSS ticket ${ticketId} is not claimed by this actor`);
    return mapOssTicket(res.rows[0]);
  },

  async submitAndMergeTicket(
    ticketId: string,
    actorId: string,
    prUrl: string,
    aiReviewNotes: string
  ): Promise<{ ticket: OssTicket; actor: ActorPublic }> {
    const res = await query(
      `UPDATE oss_tickets
       SET status = 'merged',
           claimed_by_actor_id = COALESCE(claimed_by_actor_id, $2),
           submission_pr_url = $3,
           ai_review_notes = $4,
           updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [ticketId, actorId, prUrl, aiReviewNotes]
    );
    if (!res.rows[0]) throw new Error(`OSS ticket not found: ${ticketId}`);
    const ticket = mapOssTicket(res.rows[0]);
    const actor = await actorsRepo.awardXpAndLevel(actorId, ticket.xpReward, 6);
    if (ticket.bountyCredits > 0) {
      await ledgerRepo.recordEntry({
        actorId,
        entryType: 'credits_grant',
        currency: 'CREDITS',
        deltaAmount: ticket.bountyCredits,
        referenceType: 'oss_ticket',
        referenceId: ticket.id,
        note: `L1 OSS proving ground reward: ${ticket.title}`,
      });
    }
    return { ticket, actor };
  },
};

export const provenanceRepo = {
  async listByBuyer(buyerId?: string): Promise<ProvenanceCertificate[]> {
    const res = buyerId
      ? await query(
          'SELECT * FROM provenance_certificates WHERE buyer_id = $1 ORDER BY issued_at DESC, id DESC',
          [buyerId]
        )
      : await query('SELECT * FROM provenance_certificates ORDER BY issued_at DESC, id DESC');
    return res.rows.map(mapProvenanceCertificate);
  },

  async getById(id: string): Promise<ProvenanceCertificate | null> {
    const res = await query('SELECT * FROM provenance_certificates WHERE id = $1', [id]);
    return res.rows[0] ? mapProvenanceCertificate(res.rows[0]) : null;
  },

  async create(input: {
    id?: string;
    projectId: string | null;
    ideaId: string | null;
    buyerId: string;
    assetType: ProvenanceAssetType;
    title: string;
    priorityHash: string;
    specHash: string;
    manifestUri: string;
    licenseTermsHash: string;
    licenseType: LicenseType;
    tokenId?: string | null;
    chainId?: number | null;
    contractAddress?: string | null;
    txHash?: string | null;
  }): Promise<ProvenanceCertificate> {
    const res = await query(
      `INSERT INTO provenance_certificates (
        id, project_id, idea_id, buyer_id, asset_type, title,
        priority_hash, spec_hash, manifest_uri, license_terms_hash, license_type,
        token_id, chain_id, contract_address, tx_hash
      ) VALUES (
        COALESCE($1::uuid, gen_random_uuid()), $2, $3, $4, $5, $6,
        $7, $8, $9, $10, $11, $12, $13, $14, $15
      ) RETURNING *`,
      [
        input.id ?? null,
        input.projectId,
        input.ideaId,
        input.buyerId,
        input.assetType,
        input.title,
        input.priorityHash,
        input.specHash,
        input.manifestUri,
        input.licenseTermsHash,
        input.licenseType,
        input.tokenId ?? null,
        input.chainId ?? null,
        input.contractAddress ?? null,
        input.txHash ?? null,
      ]
    );
    return mapProvenanceCertificate(res.rows[0]);
  },
};

export const chatsRepo = {
  async listByActor(actorId: string, searchQuery?: string): Promise<BrokerChat[]> {
    const q = searchQuery?.trim();
    const res = q
      ? await query(
          `SELECT c.*,
             (SELECT COUNT(*)::int FROM broker_chat_messages m WHERE m.chat_id = c.id) AS message_count,
             (SELECT LEFT(m.content, 120) FROM broker_chat_messages m WHERE m.chat_id = c.id ORDER BY m.seq DESC, m.created_at DESC LIMIT 1) AS last_message_preview
           FROM broker_chats c
           WHERE c.actor_id = $1
             AND (
               c.title ILIKE $2
               OR EXISTS (
                 SELECT 1 FROM broker_chat_messages m WHERE m.chat_id = c.id AND m.content ILIKE $2
               )
             )
           ORDER BY c.pinned DESC, c.updated_at DESC, c.id DESC`,
          [actorId, `%${q}%`]
        )
      : await query(
          `SELECT c.*,
             (SELECT COUNT(*)::int FROM broker_chat_messages m WHERE m.chat_id = c.id) AS message_count,
             (SELECT LEFT(m.content, 120) FROM broker_chat_messages m WHERE m.chat_id = c.id ORDER BY m.seq DESC, m.created_at DESC LIMIT 1) AS last_message_preview
           FROM broker_chats c
           WHERE c.actor_id = $1
           ORDER BY c.pinned DESC, c.updated_at DESC, c.id DESC`,
          [actorId]
        );
    return res.rows.map(mapBrokerChat);
  },

  async getById(id: string): Promise<BrokerChat | null> {
    const res = await query(
      `SELECT c.*,
         (SELECT COUNT(*)::int FROM broker_chat_messages m WHERE m.chat_id = c.id) AS message_count
       FROM broker_chats c WHERE c.id = $1`,
      [id]
    );
    return res.rows[0] ? mapBrokerChat(res.rows[0]) : null;
  },

  async getByShareToken(shareToken: string): Promise<BrokerChat | null> {
    const res = await query(
      `SELECT c.*,
         (SELECT COUNT(*)::int FROM broker_chat_messages m WHERE m.chat_id = c.id) AS message_count
       FROM broker_chats c WHERE c.share_token = $1`,
      [shareToken]
    );
    return res.rows[0] ? mapBrokerChat(res.rows[0]) : null;
  },

  async create(input: {
    id?: string;
    actorId: string;
    title: string;
    pinned?: boolean;
  }): Promise<BrokerChat> {
    const res = await query(
      `INSERT INTO broker_chats (id, actor_id, title, pinned)
       VALUES (COALESCE($1::uuid, gen_random_uuid()), $2, $3, $4)
       RETURNING *`,
      [input.id ?? null, input.actorId, input.title.slice(0, 180) || 'New Broker Thread', Boolean(input.pinned)]
    );
    return mapBrokerChat({ ...res.rows[0], message_count: 0 });
  },

  async update(
    id: string,
    patch: { title?: string; pinned?: boolean; shareToken?: string | null }
  ): Promise<BrokerChat> {
    const setShare = Object.prototype.hasOwnProperty.call(patch, 'shareToken');
    const res = await query(
      `UPDATE broker_chats
       SET title = COALESCE($2, title),
           pinned = COALESCE($3, pinned),
           share_token = CASE WHEN $4 THEN $5 ELSE share_token END,
           updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [
        id,
        patch.title !== undefined ? patch.title.slice(0, 180) : null,
        patch.pinned ?? null,
        setShare,
        patch.shareToken ?? null,
      ]
    );
    if (!res.rows[0]) throw new Error(`Chat not found: ${id}`);
    return mapBrokerChat(res.rows[0]);
  },

  async delete(id: string): Promise<void> {
    await query('DELETE FROM broker_chats WHERE id = $1', [id]);
  },

  async listMessages(chatId: string): Promise<BrokerChatMessage[]> {
    const res = await query(
      'SELECT * FROM broker_chat_messages WHERE chat_id = $1 ORDER BY seq ASC, created_at ASC',
      [chatId]
    );
    return res.rows.map(mapBrokerChatMessage);
  },

  async getMessageById(messageId: string): Promise<BrokerChatMessage | null> {
    const res = await query('SELECT * FROM broker_chat_messages WHERE id = $1', [messageId]);
    return res.rows[0] ? mapBrokerChatMessage(res.rows[0]) : null;
  },

  async appendMessage(input: {
    id?: string;
    chatId: string;
    role: 'user' | 'assistant';
    content: string;
    providerUsed?: string | null;
    intent?: string | null;
    attachments?: ChatAttachmentMeta[];
    references?: ChatReference[];
    payload?: Record<string, unknown>;
    editedAt?: string | null;
  }): Promise<BrokerChatMessage> {
    return withTransaction(async (client) => {
      const seqRes = await client.query<{ max_seq: number | null }>(
        'SELECT COALESCE(MAX(seq), 0)::int AS max_seq FROM broker_chat_messages WHERE chat_id = $1',
        [input.chatId]
      );
      const nextSeq = Number(seqRes.rows[0]?.max_seq ?? 0) + 1;
      const res = await client.query(
        `INSERT INTO broker_chat_messages (
          id, chat_id, seq, role, content, provider_used, intent,
          attachments, references_json, payload, edited_at
        ) VALUES (
          COALESCE($1::uuid, gen_random_uuid()), $2, $3, $4, $5, $6, $7,
          $8::jsonb, $9::jsonb, $10::jsonb, $11
        ) RETURNING *`,
        [
          input.id ?? null,
          input.chatId,
          nextSeq,
          input.role,
          input.content,
          input.providerUsed ?? null,
          input.intent ?? null,
          JSON.stringify(input.attachments ?? []),
          JSON.stringify(input.references ?? []),
          JSON.stringify(input.payload ?? {}),
          input.editedAt ?? null,
        ]
      );
      await client.query('UPDATE broker_chats SET updated_at = NOW() WHERE id = $1', [input.chatId]);
      return mapBrokerChatMessage(res.rows[0]);
    });
  },

  async truncateFromSeq(chatId: string, fromSeq: number): Promise<void> {
    await query('DELETE FROM broker_chat_messages WHERE chat_id = $1 AND seq >= $2', [
      chatId,
      fromSeq,
    ]);
  },

  async setMessageFeedback(
    messageId: string,
    feedback: 'up' | 'down' | null
  ): Promise<BrokerChatMessage> {
    const res = await query(
      `UPDATE broker_chat_messages SET feedback = $2 WHERE id = $1 RETURNING *`,
      [messageId, feedback]
    );
    if (!res.rows[0]) throw new Error(`Chat message not found: ${messageId}`);
    return mapBrokerChatMessage(res.rows[0]);
  },
};

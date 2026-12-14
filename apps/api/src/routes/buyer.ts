import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  ActorPublic,
  BlindIdeaTeaserSchema,
  BuyerDiscoveryRequestSchema,
  DesiredAssetTypeSchema,
  TopupCreditsRequestSchema,
  UnlockIdeaRequestSchema,
  redactIdeaToTeaser,
  sanitizeTaskToCleanRoomPacket,
} from '@brokerforge/shared';
import {
  actorsRepo,
  ideasRepo,
  ledgerRepo,
  mapLedgerEntry,
  projectsRepo,
  provenanceRepo,
  query,
  submissionsRepo,
  tasksRepo,
  withTransaction,
} from '@brokerforge/db';
import { getConfig } from '../config.js';
import { HttpError, isUuid } from '../errors.js';
import { assertActorScope, requireActor, requireRoles } from '../plugins/auth.js';
import {
  brokerDecomposeAndRoute,
  brokerDiscoverAndMatch,
  brokerRunAiEmployee,
  resolveAiEmployeePersona,
} from '../services/aiBroker.js';
import {
  fundLocalHardhatUsdc,
  lockProjectEscrow,
  lookupAndVerifyProvenance,
  settleProject,
} from '../services/settlement.js';

const UnlockPayloadSchema = UnlockIdeaRequestSchema.extend({
  desiredAsset: DesiredAssetTypeSchema.default('polished_product'),
  budgetUsd: z.number().min(50).optional(),
  timelineDays: z.number().int().min(1).max(365).optional(),
  buyerGoal: z.string().min(5).optional(),
});

const CommissionPayloadSchema = z
  .object({
    budgetUsd: z.number().min(50).optional(),
    timelineDays: z.number().int().min(1).max(365).optional(),
    buyerGoal: z.string().min(5).optional(),
  })
  .optional();

const SettlePayloadSchema = z
  .object({
    forceOffchain: z.boolean().optional(),
  })
  .optional();

const FaucetRequestSchema = z.object({
  actorId: z.string().uuid(),
  amountUsdc: z.number().min(1).max(100_000).default(5000),
});

export async function registerBuyerRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/buyer/credits', async (request) => {
    const actor = requireActor(request);
    const [balanceCredits, balanceUsdc, entries] = await Promise.all([
      ledgerRepo.getBalance(actor.id, 'CREDITS'),
      ledgerRepo.getBalance(actor.id, 'USDC'),
      ledgerRepo.listForActor(actor.id, 50),
    ]);
    return {
      actorId: actor.id,
      balanceCredits,
      balanceUsdc,
      entries,
    };
  });

  app.post('/api/buyer/credits/topup', async (request) => {
    const actor = requireActor(request);
    requireRoles(actor, ['buyer']);

    const rawBody = (request.body ?? {}) as Record<string, unknown>;
    const body = TopupCreditsRequestSchema.parse({
      ...rawBody,
      actorId: rawBody.actorId ?? actor.id,
    });
    assertActorScope(request, body.actorId);

    if (body.usdcAmount === undefined && body.creditsAmount === undefined) {
      throw new HttpError(
        400,
        'VALIDATION_ERROR',
        'Provide either usdcAmount or creditsAmount (conversion rate: 1 USDC = 10 CREDITS)'
      );
    }

    let usdcToDebit: number;
    let creditsToCredit: number;

    if (body.usdcAmount !== undefined && body.creditsAmount !== undefined) {
      const expectedCredits = Number((body.usdcAmount * 10).toFixed(2));
      if (Math.abs(expectedCredits - body.creditsAmount) > 0.01) {
        throw new HttpError(
          400,
          'CONVERSION_MISMATCH',
          `usdcAmount (${body.usdcAmount}) and creditsAmount (${body.creditsAmount}) must match 1 USDC = 10 CREDITS`
        );
      }
      usdcToDebit = Number(body.usdcAmount.toFixed(6));
      creditsToCredit = body.creditsAmount;
    } else if (body.usdcAmount !== undefined) {
      usdcToDebit = Number(body.usdcAmount.toFixed(6));
      creditsToCredit = Number((usdcToDebit * 10).toFixed(2));
    } else {
      creditsToCredit = body.creditsAmount!;
      usdcToDebit = Number((creditsToCredit / 10).toFixed(6));
    }

    const { entry, usdcDebitEntry, balanceCredits, balanceUsdc } = await withTransaction(
      async (client) => {
        const actorRes = await client.query('SELECT id FROM actors WHERE id = $1 FOR UPDATE', [
          body.actorId,
        ]);
        if (!actorRes.rows[0]) {
          throw new HttpError(404, 'ACTOR_NOT_FOUND', `Actor not found: ${body.actorId}`);
        }

        const usdcBalRes = await client.query<{ balance_after: string }>(
          `SELECT balance_after
           FROM credits_ledger
           WHERE actor_id = $1 AND currency = 'USDC'
           ORDER BY created_at DESC, id DESC
           LIMIT 1`,
          [body.actorId]
        );
        const currentUsdc = usdcBalRes.rows[0] ? Number(usdcBalRes.rows[0].balance_after) : 0;
        if (currentUsdc < usdcToDebit) {
          throw new HttpError(
            402,
            'INSUFFICIENT_USDC_BALANCE',
            `Insufficient USDC balance (${currentUsdc} USDC) to convert ${usdcToDebit} USDC into ${creditsToCredit} CREDITS.`
          );
        }

        const creditsBalRes = await client.query<{ balance_after: string }>(
          `SELECT balance_after
           FROM credits_ledger
           WHERE actor_id = $1 AND currency = 'CREDITS'
           ORDER BY created_at DESC, id DESC
           LIMIT 1`,
          [body.actorId]
        );
        const currentCredits = creditsBalRes.rows[0]
          ? Number(creditsBalRes.rows[0].balance_after)
          : 0;

        const nextUsdc = Number((currentUsdc - usdcToDebit).toFixed(6));
        const nextCredits = Number((currentCredits + creditsToCredit).toFixed(6));

        const debitInsert = await client.query(
          `INSERT INTO credits_ledger (
            actor_id, entry_type, currency, delta_amount, balance_after,
            reference_type, reference_id, note
          ) VALUES ($1, 'subscription_topup', 'USDC', $2, $3, 'credits_conversion', $4, $5)
          RETURNING *`,
          [
            body.actorId,
            -usdcToDebit,
            nextUsdc,
            body.planName,
            `Converted ${usdcToDebit} USDC -> ${creditsToCredit} CREDITS (${body.planName})`,
          ]
        );

        const creditInsert = await client.query(
          `INSERT INTO credits_ledger (
            actor_id, entry_type, currency, delta_amount, balance_after,
            reference_type, reference_id, note
          ) VALUES ($1, 'subscription_topup', 'CREDITS', $2, $3, 'usdc_conversion', $4, $5)
          RETURNING *`,
          [
            body.actorId,
            creditsToCredit,
            nextCredits,
            body.planName,
            `Buyer credits top-up (${body.planName}): +${creditsToCredit} CREDITS (-${usdcToDebit} USDC)`,
          ]
        );

        return {
          usdcDebitEntry: mapLedgerEntry(debitInsert.rows[0]),
          entry: mapLedgerEntry(creditInsert.rows[0]),
          balanceCredits: nextCredits,
          balanceUsdc: nextUsdc,
        };
      }
    );

    return {
      entry,
      usdcDebitEntry,
      balanceCredits,
      balanceUsdc,
    };
  });

  app.post('/api/buyer/usdc/faucet', async (request) => {
    const actor = requireActor(request);
    requireRoles(actor, ['buyer']);

    const rawBody = (request.body ?? {}) as Record<string, unknown>;
    const body = FaucetRequestSchema.parse({
      ...rawBody,
      actorId: rawBody.actorId ?? actor.id,
    });
    assertActorScope(request, body.actorId);

    const faucetRes = await fundLocalHardhatUsdc({
      actor,
      amountUsdc: body.amountUsdc,
    });

    const [balanceUsdc, balanceCredits] = await Promise.all([
      ledgerRepo.getBalance(body.actorId, 'USDC'),
      ledgerRepo.getBalance(body.actorId, 'CREDITS'),
    ]);

    return {
      entry: faucetRes.entry,
      txHash: faucetRes.txHash,
      walletAddress: faucetRes.walletAddress,
      onChainBalanceUsdc: faucetRes.onChainBalanceUsdc,
      balanceUsdc,
      balanceCredits,
    };
  });

  app.get('/api/buyer/catalog', async (request) => {
    const actor = requireActor(request);
    requireRoles(actor, ['buyer']);

    const queryObj = (request.query ?? {}) as {
      domain?: string;
      q?: string;
      maxCredits?: string;
      limit?: string;
      offset?: string;
    };

    const allIdeas = await ideasRepo.list();
    const eligible = allIdeas.filter((idea) => {
      if (!idea.antiSpamPassed) return false;
      if (
        idea.bountyStatus === 'rejected_spam' ||
        idea.bountyStatus === 'rejected_duplicate' ||
        idea.bountyStatus === 'pending_audit'
      ) {
        return false;
      }
      if (idea.exclusiveBuyerId && idea.exclusiveBuyerId !== actor.id) {
        return false;
      }
      return true;
    });

    const domainCountsMap = new Map<string, number>();
    for (const idea of eligible) {
      const key = idea.domain.toLowerCase();
      domainCountsMap.set(key, (domainCountsMap.get(key) ?? 0) + 1);
    }
    const domains = Array.from(domainCountsMap.entries())
      .map(([domain, count]) => ({ domain, count }))
      .sort((a, b) => b.count - a.count || a.domain.localeCompare(b.domain));

    const domainFilter = queryObj.domain?.trim().toLowerCase();
    const qFilter = queryObj.q?.trim().toLowerCase();
    const maxCr = queryObj.maxCredits ? Number(queryObj.maxCredits) : undefined;

    const filtered = eligible.filter((idea) => {
      if (domainFilter && domainFilter !== 'all' && idea.domain.toLowerCase() !== domainFilter) {
        return false;
      }
      if (maxCr !== undefined && Number.isFinite(maxCr) && idea.unlockCostCredits > maxCr) {
        return false;
      }
      if (qFilter) {
        const hay = `${idea.domain} ${idea.redactedSummary} ${idea.targetAudience} ${idea.techHints.join(' ')}`.toLowerCase();
        if (!hay.includes(qFilter)) return false;
      }
      return true;
    });

    const limit = Math.max(1, Math.min(50, Number(queryObj.limit || 12)));
    const offset = Math.max(0, Number(queryObj.offset || 0));
    const slice = filtered.slice(offset, offset + limit);

    const teasers = slice.map((idea) => {
      const qualityFit = Math.round(
        Math.min(
          98,
          Math.max(
            60,
            (idea.noveltyScore + idea.feasibilityScore + idea.semanticUniquenessScore) / 3
          )
        )
      );
      return BlindIdeaTeaserSchema.parse(redactIdeaToTeaser(idea, qualityFit));
    });

    return {
      domains,
      totalCount: filtered.length,
      totalCatalogCount: eligible.length,
      limit,
      offset,
      teasers,
    };
  });

  app.post('/api/buyer/discover', async (request) => {
    const actor = requireActor(request);
    requireRoles(actor, ['buyer']);

    const rawBody = (request.body ?? {}) as Record<string, unknown>;
    const body = BuyerDiscoveryRequestSchema.parse({
      ...rawBody,
      buyerId: rawBody.buyerId ?? actor.id,
    });
    assertActorScope(request, body.buyerId ?? actor.id);

    const { discoveryFeeCredits } = getConfig();
    if (discoveryFeeCredits > 0) {
      const currentCredits = await ledgerRepo.getBalance(actor.id, 'CREDITS');
      if (currentCredits < discoveryFeeCredits) {
        throw new HttpError(
          402,
          'INSUFFICIENT_BALANCE',
          `Insufficient CREDITS (${currentCredits}) for AI Broker discovery (cost ${discoveryFeeCredits}). Top up credits first.`
        );
      }
      await ledgerRepo.recordEntry({
        actorId: actor.id,
        entryType: 'idea_unlock_spend',
        currency: 'CREDITS',
        deltaAmount: -discoveryFeeCredits,
        referenceType: 'discovery',
        referenceId: body.domain,
        note: `AI Broker blind discovery scan (${body.domain}, ${body.desiredAsset})`,
      });
    }

    const allIdeas = await ideasRepo.list();
    const eligibleIdeas = allIdeas.filter((idea) => {
      if (!idea.antiSpamPassed) return false;
      if (
        idea.bountyStatus === 'rejected_spam' ||
        idea.bountyStatus === 'rejected_duplicate' ||
        idea.bountyStatus === 'pending_audit'
      ) {
        return false;
      }
      if (idea.exclusiveBuyerId && idea.exclusiveBuyerId !== actor.id) {
        return false;
      }
      return true;
    });

    const discovery = await brokerDiscoverAndMatch({
      request: body,
      vaultIdeas: eligibleIdeas,
      limit: body.limit ?? 6,
    });

    // Enforce strict BlindIdeaTeaser shape (never fullDescription or ideatorId)
    const ideaMap = new Map(eligibleIdeas.map((i) => [i.id, i]));
    const redactedMatches = discovery.matches.map((m) => {
      const orig = ideaMap.get(m.ideaId);
      return BlindIdeaTeaserSchema.parse(orig ? redactIdeaToTeaser(orig, m.fitScore) : m);
    });

    const remainingCredits = await ledgerRepo.getBalance(actor.id, 'CREDITS');

    return {
      discoverySummary: discovery.discoverySummary,
      recommendedAsset: discovery.recommendedAsset,
      matches: redactedMatches,
      providerUsed: discovery.providerUsed,
      creditsSpent: discoveryFeeCredits,
      remainingCredits,
    };
  });

  app.post('/api/buyer/unlock', async (request) => {
    const actor = requireActor(request);
    requireRoles(actor, ['buyer']);

    const rawBody = (request.body ?? {}) as Record<string, unknown>;
    const body = UnlockPayloadSchema.parse({
      ...rawBody,
      buyerId: rawBody.buyerId ?? actor.id,
    });
    assertActorScope(request, body.buyerId);

    let unlockRes;
    try {
      unlockRes = await ideasRepo.unlockForBuyer({
        ideaId: body.ideaId,
        buyerId: body.buyerId,
        exclusiveLock: body.exclusiveLock,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('exclusively locked')) {
        throw new HttpError(409, 'IDEA_EXCLUSIVELY_LOCKED', msg);
      }
      throw err;
    }

    const existingProjects = await projectsRepo.list(body.buyerId);
    let project = existingProjects.find(
      (p) => p.ideaId === unlockRes.idea.id && p.status === 'matched'
    );

    const targetBudget =
      body.budgetUsd ??
      (body.desiredAsset === 'raw_idea'
        ? Math.max(100, unlockRes.idea.rawIdeaValuationUsd)
        : Math.max(250, unlockRes.idea.suggestedBuildBudgetUsd));

    if (!project) {
      project = await projectsRepo.create({
        buyerId: body.buyerId,
        ideaId: unlockRes.idea.id,
        desiredAsset: body.desiredAsset,
        title: unlockRes.idea.title,
        buyerGoal: body.buyerGoal ?? unlockRes.idea.problemStatement,
        domain: unlockRes.idea.domain,
        timelineDays: body.timelineDays ?? 14,
        budgetUsd: targetBudget,
        escrowAmountUsdc: targetBudget,
        status: 'matched',
        settlementRail: getConfig().evmEnabled ? 'evm_usdc_escrow' : 'offchain_credits',
      });
    } else if (project.desiredAsset !== body.desiredAsset) {
      const updatedRes = await query(
        `UPDATE projects
         SET desired_asset = $2, budget_usd = $3, escrow_amount_usdc = $3, updated_at = NOW()
         WHERE id = $1
         RETURNING *`,
        [project.id, body.desiredAsset, targetBudget]
      );
      if (updatedRes.rows[0]) {
        project = (await projectsRepo.getById(project.id)) ?? project;
      }
    }

    return {
      idea: unlockRes.idea,
      project,
      creditsSpent: unlockRes.creditsSpent,
      remainingCredits: unlockRes.remainingCredits,
      blindMatchLock: unlockRes.idea.blindMatchLock,
    };
  });

  app.post('/api/buyer/projects/:id/commission', async (request) => {
    const actor = requireActor(request);
    requireRoles(actor, ['buyer']);

    const { id } = request.params as { id: string };
    if (!isUuid(id)) {
      throw new HttpError(400, 'INVALID_ID', 'Project id must be a UUID');
    }

    const project = await projectsRepo.getById(id);
    if (!project) {
      throw new HttpError(404, 'PROJECT_NOT_FOUND', `Project not found: ${id}`);
    }
    if (project.buyerId !== actor.id) {
      throw new HttpError(403, 'FORBIDDEN', 'Only the owning buyer can commission this project');
    }

    const patchBody = CommissionPayloadSchema.parse(request.body);
    if (
      project.desiredAsset === 'raw_idea' ||
      patchBody?.budgetUsd ||
      patchBody?.timelineDays ||
      patchBody?.buyerGoal
    ) {
      await query(
        `UPDATE projects
         SET budget_usd = COALESCE($2, budget_usd),
             escrow_amount_usdc = COALESCE($2, escrow_amount_usdc),
             timeline_days = COALESCE($3, timeline_days),
             buyer_goal = COALESCE($4, buyer_goal),
             desired_asset = 'polished_product',
             updated_at = NOW()
         WHERE id = $1`,
        [
          project.id,
          patchBody?.budgetUsd ?? null,
          patchBody?.timelineDays ?? null,
          patchBody?.buyerGoal ?? null,
        ]
      );
    }

    let freshProject = (await projectsRepo.getById(id))!;
    const idea = freshProject.ideaId ? await ideasRepo.getById(freshProject.ideaId) : null;
    const escrowTargetUsdc = Number(
      (freshProject.escrowAmountUsdc > 0
        ? freshProject.escrowAmountUsdc
        : freshProject.budgetUsd || 100
      ).toFixed(6)
    );

    const existingEscrowLedger = await query<{ c: string }>(
      `SELECT COUNT(*)::text AS c FROM credits_ledger
       WHERE actor_id = $1 AND entry_type = 'escrow_lock' AND reference_type = 'project' AND reference_id = $2`,
      [actor.id, freshProject.id]
    );
    if (Number(existingEscrowLedger.rows[0]?.c ?? 0) === 0) {
      const buyerUsdc = await ledgerRepo.getBalance(actor.id, 'USDC');
      if (buyerUsdc < escrowTargetUsdc) {
        throw new HttpError(
          402,
          'INSUFFICIENT_USDC_BALANCE',
          `Insufficient USDC balance (${buyerUsdc} USDC) to lock ${escrowTargetUsdc} USDC escrow for commissioning.`
        );
      }
    }

    let tasks = await tasksRepo.listByProject(freshProject.id);
    let routingNotes = 'Loaded existing clean-room pipeline tasks.';
    let providerUsed = 'existing';
    let pendingTaskInserts: Array<{
      projectId: string;
      taskKind: (typeof tasks)[number]['taskKind'];
      title: string;
      objective: string;
      inputContract: Record<string, unknown>;
      outputContract: Record<string, unknown>;
      acceptanceCriteria: string[];
      sanitizedContext: string;
      requiredLevel: (typeof tasks)[number]['requiredLevel'];
      bountyUsdc: number;
      executionMode: (typeof tasks)[number]['executionMode'];
      status: 'open';
      assignedAiEmployee: string | null;
      deadlineAt: string | null;
    }> | null = null;

    if (tasks.length === 0) {
      const decomposition = await brokerDecomposeAndRoute({
        request: {
          projectId: freshProject.id,
          title: freshProject.title,
          buyerGoal: freshProject.buyerGoal,
          domain: freshProject.domain,
          budgetUsd: Math.max(50, freshProject.budgetUsd),
          timelineDays: freshProject.timelineDays,
          ideaFullDescription: idea?.fullDescription,
        },
        extraRedactedTerms: [
          actor.handle,
          actor.displayName,
          idea?.ideatorId ?? '',
        ].filter(Boolean),
      });

      routingNotes = decomposition.routingNotes;
      providerUsed = decomposition.providerUsed;

      const workers = await actorsRepo.list('worker');
      const maxWorkerLevelNum = workers.reduce((max, w) => Math.max(max, w.levelNumber), 2);

      pendingTaskInserts = decomposition.packets.map((p) => {
        const tierCap = freshProject.budgetUsd >= 5000 ? 5 : p.taskKind === 'build' ? 3 : 2;
        const capNum = Math.min(maxWorkerLevelNum, tierCap);
        const rawNum = Number(p.requiredLevel.slice(1));
        const normalizedLevel =
          rawNum > capNum ? (`L${capNum}` as typeof p.requiredLevel) : p.requiredLevel;
        return {
          projectId: freshProject.id,
          taskKind: p.taskKind,
          title: p.title,
          objective: p.objective,
          inputContract: p.inputContract,
          outputContract: p.outputContract,
          acceptanceCriteria: p.acceptanceCriteria,
          sanitizedContext: p.sanitizedContext,
          requiredLevel: normalizedLevel,
          bountyUsdc: p.bountyUsdc,
          executionMode: p.executionMode,
          status: 'open',
          assignedAiEmployee:
            p.executionMode === 'internal_ai_employee'
              ? resolveAiEmployeePersona(p.taskKind)
              : null,
          deadlineAt: p.deadlineAt,
        };
      });
    }

    const escrowLock = await lockProjectEscrow({
      project: freshProject,
      buyer: actor,
      amountUsdc: escrowTargetUsdc,
    });
    freshProject = escrowLock.project;

    if (pendingTaskInserts) {
      tasks = await tasksRepo.createMany(pendingTaskInserts);
    }

    // Auto-execute internal AI Employee tasks that are open or need revision (in parallel for fast latency)
    const aiTasks = tasks.filter(
      (t) =>
        t.executionMode === 'internal_ai_employee' &&
        (t.status === 'open' || t.status === 'revision_requested')
    );
    const aiResults = await Promise.all(
      aiTasks.map(async (task) => {
        const packet = sanitizeTaskToCleanRoomPacket(task);
        const aiResult = await brokerRunAiEmployee({
          packet,
          revisionFeedback: task.revisionInstructions,
          aiEmployeeId: task.assignedAiEmployee ?? resolveAiEmployeePersona(task.taskKind),
        });
        return { task, aiResult };
      })
    );
    const aiExecutedTaskIds: string[] = [];
    for (const { task, aiResult } of aiResults) {
      await submissionsRepo.create({
        taskId: task.id,
        workerActorId: null,
        isAiEmployee: true,
        summary: aiResult.summary,
        deliverableArtifact: aiResult.deliverableArtifact,
        testResults: aiResult.testResults,
        sandboxLogs: aiResult.sandboxLogs,
        status: 'in_jury',
      });
      aiExecutedTaskIds.push(task.id);
    }

    const latestTasks = await tasksRepo.listByProject(freshProject.id);
    const submissions = (
      await Promise.all(latestTasks.map((t) => submissionsRepo.listByTask(t.id)))
    ).flat();

    const allInReviewOrBetter =
      latestTasks.length > 0 &&
      latestTasks.every((t) => ['in_review', 'approved', 'settled'].includes(t.status));

    const updatedProject = await projectsRepo.updateStatus(freshProject.id, {
      status: allInReviewOrBetter ? 'jury_review' : 'in_build',
    });

    return {
      project: updatedProject,
      tasks: latestTasks.map((t) => sanitizeTaskToCleanRoomPacket(t)),
      submissions: submissions.map((s) => ({ ...s, workerActorId: null })),
      routingNotes,
      providerUsed,
      aiExecutedTaskIds,
    };
  });

  app.post('/api/buyer/projects/:id/settle', async (request) => {
    const actor = requireActor(request);
    requireRoles(actor, ['buyer']);

    const { id } = request.params as { id: string };
    if (!isUuid(id)) {
      throw new HttpError(400, 'INVALID_ID', 'Project id must be a UUID');
    }

    const project = await projectsRepo.getById(id);
    if (!project) {
      throw new HttpError(404, 'PROJECT_NOT_FOUND', `Project not found: ${id}`);
    }
    if (project.buyerId !== actor.id) {
      throw new HttpError(403, 'FORBIDDEN', 'Only the owning buyer can settle this project');
    }
    if (project.status === 'settled') {
      const existingCerts = await provenanceRepo.listByBuyer(actor.id);
      const existing = existingCerts.find((c) => c.projectId === project.id) ?? null;
      throw new HttpError(409, 'ALREADY_SETTLED', 'Project is already settled', {
        provenance: existing,
      });
    }

    const settleBody = SettlePayloadSchema.parse(request.body);
    const config = getConfig();
    if (settleBody?.forceOffchain && config.evmEnabled) {
      throw new HttpError(
        400,
        'FORCE_OFFCHAIN_FORBIDDEN',
        'forceOffchain is disallowed when EVM settlement is enabled'
      );
    }

    const [idea, tasks, allActors] = await Promise.all([
      project.ideaId ? ideasRepo.getById(project.ideaId) : Promise.resolve(null),
      tasksRepo.listByProject(project.id),
      actorsRepo.list(),
    ]);

    if (project.desiredAsset === 'polished_product') {
      const nonCancelled = tasks.filter((t) => t.status !== 'cancelled');
      const approvedCount = nonCancelled.filter((t) => t.status === 'approved').length;
      if (tasks.length === 0 || nonCancelled.length === 0 || approvedCount !== nonCancelled.length) {
        throw new HttpError(
          409,
          'PROJECT_NOT_READY_FOR_SETTLEMENT',
          `Cannot settle polished_product project before all clean-room tasks are approved by L1 Jury (${approvedCount}/${nonCancelled.length} approved).`,
          {
            totalTasks: tasks.length,
            activeTasks: nonCancelled.length,
            approvedTasks: approvedCount,
            pendingTaskIds: nonCancelled.filter((t) => t.status !== 'approved').map((t) => t.id),
          }
        );
      }
    }

    const actorsById = new Map<string, ActorPublic>(allActors.map((a) => [a.id, a]));

    const result = await settleProject({
      project,
      buyer: actor,
      idea,
      tasks,
      actorsById,
      forceOffchain: settleBody?.forceOffchain,
    });

    return result;
  });

  app.get('/api/buyer/projects', async (request) => {
    const actor = requireActor(request);
    const projects = await projectsRepo.list(actor.id);
    return { projects };
  });

  app.get('/api/buyer/projects/:id', async (request) => {
    const actor = requireActor(request);
    const { id } = request.params as { id: string };
    if (!isUuid(id)) {
      throw new HttpError(400, 'INVALID_ID', 'Project id must be a UUID');
    }

    const project = await projectsRepo.getById(id);
    if (!project) {
      throw new HttpError(404, 'PROJECT_NOT_FOUND', `Project not found: ${id}`);
    }
    if (project.buyerId !== actor.id) {
      throw new HttpError(403, 'FORBIDDEN', 'Only the owning buyer can view this project deal room');
    }

    const [idea, tasks, allBuyerCerts] = await Promise.all([
      project.ideaId ? ideasRepo.getById(project.ideaId) : Promise.resolve(null),
      tasksRepo.listByProject(project.id),
      provenanceRepo.listByBuyer(actor.id),
    ]);

    const submissions = (
      await Promise.all(tasks.map((t) => submissionsRepo.listByTask(t.id)))
    ).flat();
    const provenance = allBuyerCerts.find((c) => c.projectId === project.id) ?? null;

    return {
      project,
      idea,
      tasks: tasks.map((t) => sanitizeTaskToCleanRoomPacket(t)),
      submissions: submissions.map((s) => ({ ...s, workerActorId: null })),
      provenance,
    };
  });

  app.post('/api/buyer/projects/:id/cancel', async (request) => {
    const actor = requireActor(request);
    requireRoles(actor, ['buyer']);

    const { id } = request.params as { id: string };
    if (!isUuid(id)) {
      throw new HttpError(400, 'INVALID_ID', 'Project id must be a UUID');
    }

    const project = await projectsRepo.getById(id);
    if (!project) {
      throw new HttpError(404, 'PROJECT_NOT_FOUND', `Project not found: ${id}`);
    }
    if (project.buyerId !== actor.id) {
      throw new HttpError(403, 'FORBIDDEN', 'Only the owning buyer can cancel this project');
    }
    if (project.status === 'settled' || project.status === 'refunded') {
      throw new HttpError(409, 'PROJECT_NOT_CANCELLABLE', `Project is already ${project.status}`);
    }

    const tasks = await tasksRepo.listByProject(project.id);
    const hasSettledOrApprovedTask = tasks.some(
      (t) => t.status === 'settled' || t.status === 'approved'
    );
    if (hasSettledOrApprovedTask) {
      throw new HttpError(
        409,
        'APPROVED_TASKS_EXIST',
        'Cannot cancel project after clean-room tasks have been approved by L1 Jury'
      );
    }

    const updatedProject = await withTransaction(async (client) => {
      await client.query(
        `UPDATE fungible_tasks SET status = 'cancelled', updated_at = NOW()
         WHERE project_id = $1 AND status NOT IN ('settled', 'approved')`,
        [project.id]
      );
      const upd = await client.query(
        `UPDATE projects SET status = 'refunded', updated_at = NOW() WHERE id = $1 RETURNING *`,
        [project.id]
      );
      return upd.rows[0];
    });

    let refundedUsdc = 0;
    if (project.escrowTxHash && project.escrowAmountUsdc > 0) {
      refundedUsdc = project.escrowAmountUsdc;
      await ledgerRepo.recordEntry({
        actorId: actor.id,
        entryType: 'escrow_refund',
        currency: 'USDC',
        deltaAmount: refundedUsdc,
        referenceType: 'project',
        referenceId: project.id,
        note: `Escrow refund for cancelled project "${project.title}"`,
      });
    }

    const balanceUsdc = await ledgerRepo.getBalance(actor.id, 'USDC');
    return {
      project: updatedProject,
      refundedUsdc,
      balanceUsdc,
    };
  });

  app.get('/api/buyer/projects/:id/export', async (request, reply) => {
    const actor = requireActor(request);
    requireRoles(actor, ['buyer']);

    const { id } = request.params as { id: string };
    if (!isUuid(id)) {
      throw new HttpError(400, 'INVALID_ID', 'Project id must be a UUID');
    }

    const project = await projectsRepo.getById(id);
    if (!project) {
      throw new HttpError(404, 'PROJECT_NOT_FOUND', `Project not found: ${id}`);
    }
    if (project.buyerId !== actor.id) {
      throw new HttpError(403, 'FORBIDDEN', 'Only the owning buyer can export project deliverables');
    }

    const format = ((request.query as { format?: string } | undefined)?.format ?? 'json').toLowerCase();
    const [idea, tasks, allBuyerCerts] = await Promise.all([
      project.ideaId ? ideasRepo.getById(project.ideaId) : Promise.resolve(null),
      tasksRepo.listByProject(project.id),
      provenanceRepo.listByBuyer(actor.id),
    ]);
    const submissions = (
      await Promise.all(tasks.map((t) => submissionsRepo.listByTask(t.id)))
    ).flat();
    const provenance = allBuyerCerts.find((c) => c.projectId === project.id) ?? null;

    const slug =
      project.title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 48) || 'brokerforge-deliverable';

    if (format === 'md' || format === 'markdown') {
      const lines: string[] = [
        `# ${project.title}`,
        '',
        `- **Project ID:** \`${project.id}\``,
        `- **Status:** ${project.status}`,
        `- **Desired Asset:** ${project.desiredAsset}`,
        `- **Domain:** ${project.domain}`,
        `- **Budget / Escrow:** $${project.budgetUsd} / $${project.escrowAmountUsdc} USDC`,
        '',
      ];
      if (idea) {
        lines.push(
          '## Unlocked Vault Specification',
          '',
          `**Problem:** ${idea.problemStatement}`,
          '',
          idea.fullDescription,
          '',
          `- **Priority Hash:** \`${idea.priorityHash}\``,
          ''
        );
      }
      if (provenance) {
        lines.push(
          '## Cryptographic Provenance Certificate',
          '',
          `- **License Type:** ${provenance.licenseType}`,
          `- **Token ID:** ${provenance.tokenId ?? 'off-chain'}`,
          `- **Spec Hash:** \`${provenance.specHash}\``,
          `- **License Terms Hash:** \`${provenance.licenseTermsHash}\``,
          ''
        );
      }
      lines.push(`## Clean-Room Deliverables (${submissions.length})`, '');
      for (const t of tasks) {
        const sub = submissions.find((s) => s.taskId === t.id);
        lines.push(`### [${t.taskKind.toUpperCase()}] ${t.title} (${t.status})`, '');
        lines.push(t.objective, '');
        if (sub) {
          lines.push(`**Submission Summary:** ${sub.summary}`, '');
          lines.push(`**Artifact Hash:** \`${sub.artifactHash}\``, '');
          const filesObj = (sub.deliverableArtifact as { files?: Record<string, unknown>; testFiles?: Record<string, unknown> })?.files ??
            (sub.deliverableArtifact as { testFiles?: Record<string, unknown> })?.testFiles;
          if (filesObj && typeof filesObj === 'object') {
            for (const [fname, content] of Object.entries(filesObj)) {
              lines.push(`#### \`${fname}\``, '', '```', String(content), '```', '');
            }
          } else {
            lines.push('```json', JSON.stringify(sub.deliverableArtifact, null, 2), '```', '');
          }
        }
      }
      reply.header('Content-Type', 'text/markdown; charset=utf-8');
      reply.header('Content-Disposition', `attachment; filename="${slug}-deliverables.md"`);
      return reply.send(lines.join('\n'));
    }

    const bundle = {
      exportedAt: new Date().toISOString(),
      project,
      idea,
      provenance,
      tasks: tasks.map((t) => sanitizeTaskToCleanRoomPacket(t)),
      deliverables: submissions.map((s) => ({
        id: s.id,
        taskId: s.taskId,
        summary: s.summary,
        status: s.status,
        artifactHash: s.artifactHash,
        deliverableArtifact: s.deliverableArtifact,
        testResults: s.testResults,
        sandboxLogs: s.sandboxLogs,
        createdAt: s.createdAt,
      })),
    };
    reply.header('Content-Type', 'application/json; charset=utf-8');
    reply.header('Content-Disposition', `attachment; filename="${slug}-bundle.json"`);
    return reply.send(JSON.stringify(bundle, null, 2));
  });

  app.get('/api/provenance/:id', async (request) => {
    const { id } = request.params as { id: string };
    const found = await lookupAndVerifyProvenance(id);
    if (!found) {
      throw new HttpError(404, 'PROVENANCE_NOT_FOUND', `Provenance certificate not found: ${id}`);
    }
    return {
      provenance: found.certificate,
      certificate: found.certificate,
      onChainVerification: found.onChainVerification,
    };
  });
}

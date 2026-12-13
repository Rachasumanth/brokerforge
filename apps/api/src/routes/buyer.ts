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
  projectsRepo,
  provenanceRepo,
  query,
  submissionsRepo,
  tasksRepo,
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
import { lookupAndVerifyProvenance, settleProject } from '../services/settlement.js';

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

    const entry = await ledgerRepo.recordEntry({
      actorId: body.actorId,
      entryType: 'subscription_topup',
      currency: 'CREDITS',
      deltaAmount: body.creditsAmount,
      referenceType: 'subscription',
      referenceId: body.planName,
      note: `Buyer credits top-up (${body.planName}): +${body.creditsAmount} CREDITS`,
    });

    const [balanceCredits, balanceUsdc] = await Promise.all([
      ledgerRepo.getBalance(body.actorId, 'CREDITS'),
      ledgerRepo.getBalance(body.actorId, 'USDC'),
    ]);

    return {
      entry,
      balanceCredits,
      balanceUsdc,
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
      limit: 4,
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

    const freshProject = (await projectsRepo.getById(id))!;
    const idea = freshProject.ideaId ? await ideasRepo.getById(freshProject.ideaId) : null;

    let tasks = await tasksRepo.listByProject(freshProject.id);
    let routingNotes = 'Loaded existing clean-room pipeline tasks.';
    let providerUsed = 'existing';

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

      tasks = await tasksRepo.createMany(
        decomposition.packets.map((p) => {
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
        })
      );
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
    const [idea, tasks, allActors] = await Promise.all([
      project.ideaId ? ideasRepo.getById(project.ideaId) : Promise.resolve(null),
      tasksRepo.listByProject(project.id),
      actorsRepo.list(),
    ]);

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

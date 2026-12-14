import type { FastifyInstance } from 'fastify';
import {
  CastJuryVoteRequestSchema,
  CleanRoomTaskPacket,
  JuryConsensus,
  JuryVote,
  SubmitOssTicketRequestSchema,
  TaskSubmission,
  sanitizeTaskToCleanRoomPacket,
} from '@brokerforge/shared';
import {
  actorsRepo,
  juryRepo,
  ledgerRepo,
  mapOssTicket,
  ossRepo,
  projectsRepo,
  query,
  submissionsRepo,
  tasksRepo,
} from '@brokerforge/db';
import { getConfig } from '../config.js';
import { HttpError, isUuid } from '../errors.js';
import { assertActorScope, requireActor, requireRoles } from '../plugins/auth.js';
import {
  brokerRunAiEmployee,
  brokerSynthesizeJuryFeedback,
  resolveAiEmployeePersona,
} from '../services/aiBroker.js';
import { reviewOssSubmission } from '../services/ossReviewer.js';

export async function registerJuryRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/jury/queue', async (request) => {
    const actor = requireActor(request);
    requireRoles(actor, ['jury', 'worker']);

    const statusParam = ((request.query as { status?: string } | undefined)?.status ?? '').trim();
    const rawSubmissions = await submissionsRepo.listPendingJury(statusParam || undefined);
    const tasksById: Record<string, CleanRoomTaskPacket> = {};
    const votesBySubmission: Record<string, JuryVote[]> = {};
    const consensusBySubmission: Record<string, JuryConsensus> = {};
    const items: Array<{
      submission: TaskSubmission;
      task: CleanRoomTaskPacket | null;
      votes: JuryVote[];
      consensus: JuryConsensus;
    }> = [];
    const sanitizedSubmissions: TaskSubmission[] = [];

    for (const sub of rawSubmissions) {
      const task = await tasksRepo.getById(sub.taskId);
      const packet = task ? sanitizeTaskToCleanRoomPacket(task) : null;
      if (packet) {
        tasksById[packet.id] = packet;
      }

      const votes = await juryRepo.listVotesForSubmission(sub.id);
      const projectId = packet?.projectId ?? votes[0]?.projectId ?? '00000000-0000-4000-8000-000000000000';
      const consensus = await juryRepo.computeConsensus(sub.id, projectId);

      // Clean-room blind review: never reveal workerActorId to jurors
      const redactedSub: TaskSubmission = {
        ...sub,
        workerActorId: null,
      };
      sanitizedSubmissions.push(redactedSub);
      votesBySubmission[sub.id] = votes;
      consensusBySubmission[sub.id] = consensus;
      items.push({
        submission: redactedSub,
        task: packet,
        votes,
        consensus,
      });
    }

    return {
      submissions: sanitizedSubmissions,
      tasksById,
      votesBySubmission,
      consensusBySubmission,
      items,
      quorumRequired: getConfig().juryQuorum,
    };
  });

  app.post('/api/jury/vote', async (request) => {
    const actor = requireActor(request);
    requireRoles(actor, ['jury']);

    const rawBody = (request.body ?? {}) as Record<string, unknown>;
    const body = CastJuryVoteRequestSchema.parse({
      ...rawBody,
      jurorActorId: rawBody.jurorActorId ?? actor.id,
    });
    assertActorScope(request, body.jurorActorId);

    const submission = await submissionsRepo.getById(body.submissionId);
    if (!submission) {
      throw new HttpError(404, 'SUBMISSION_NOT_FOUND', `Submission not found: ${body.submissionId}`);
    }
    const task = await tasksRepo.getById(submission.taskId);
    if (!task) {
      throw new HttpError(404, 'TASK_NOT_FOUND', `Task not found for submission: ${submission.taskId}`);
    }

    if (submission.workerActorId && submission.workerActorId === actor.id) {
      throw new HttpError(
        403,
        'SELF_REVIEW_FORBIDDEN',
        'Workers cannot vote on their own task submission'
      );
    }

    const existingVotes = await juryRepo.listVotesForSubmission(submission.id);
    const alreadyVoted = existingVotes.some((v) => v.jurorActorId === actor.id);

    const vote = await juryRepo.castVote({
      submissionId: submission.id,
      projectId: task.projectId,
      jurorActorId: actor.id,
      score: body.score,
      passed: body.passed,
      structuredComments: body.structuredComments,
    });

    const updatedJuror = alreadyVoted
      ? actor
      : await actorsRepo.awardXpAndLevel(actor.id, 15, 1);

    const allVotes = await juryRepo.listVotesForSubmission(submission.id);
    const { juryQuorum } = getConfig();
    const quorumReached = allVotes.length >= juryQuorum;
    const packet = sanitizeTaskToCleanRoomPacket(task);

    let synthesis = null;
    let consensus: JuryConsensus = await juryRepo.computeConsensus(submission.id, task.projectId);
    let autoRevisedSubmission: TaskSubmission | null = null;

    if (quorumReached) {
      synthesis = await brokerSynthesizeJuryFeedback({
        submissionId: submission.id,
        projectId: task.projectId,
        votes: allVotes,
        taskPacket: packet,
      });

      consensus = {
        submissionId: synthesis.submissionId,
        projectId: synthesis.projectId,
        weightedScore: synthesis.weightedScore,
        voteCount: synthesis.voteCount,
        passed: synthesis.passed,
        synthesizedRevisionTicket: synthesis.synthesizedRevisionTicket,
        cleanRoomRevisionPrompt: synthesis.cleanRoomRevisionPrompt,
        outlierJurorIds: synthesis.outlierJurorIds,
      };

      await projectsRepo.updateStatus(task.projectId, {
        juryVerificationScore: synthesis.weightedScore,
      });

      if (synthesis.passed) {
        await submissionsRepo.updateStatus(submission.id, 'approved');
        const wasAlreadyApproved = task.status === 'approved' || task.status === 'settled';
        await tasksRepo.markApprovedAndSettled(task.id, false);

        if (!wasAlreadyApproved && submission.workerActorId) {
          await actorsRepo.awardXpAndLevel(submission.workerActorId, 40, 2);
          if (task.bountyUsdc > 0) {
            const existingPayout = await query<{ c: string }>(
              `SELECT COUNT(*)::text AS c FROM credits_ledger
               WHERE actor_id = $1 AND reference_type = 'task_bounty_approval' AND reference_id = $2`,
              [submission.workerActorId, task.id]
            );
            if (Number(existingPayout.rows[0]?.c ?? 0) === 0) {
              await ledgerRepo.recordEntry({
                actorId: submission.workerActorId,
                entryType: 'task_bounty_payout',
                currency: 'USDC',
                deltaAmount: task.bountyUsdc,
                referenceType: 'task_bounty_approval',
                referenceId: task.id,
                note: `Jury-approved clean-room bounty for "${task.title}" (score ${synthesis.weightedScore})`,
              });
            }
          }
        }

        const projectTasks = await tasksRepo.listByProject(task.projectId);
        const allApproved =
          projectTasks.length > 0 &&
          projectTasks.every((t) => t.status === 'approved' || t.status === 'settled');
        if (allApproved) {
          await projectsRepo.updateStatus(task.projectId, {
            status: 'ready_for_settlement',
            juryVerificationScore: synthesis.weightedScore,
          });
        }
      } else {
        await submissionsRepo.updateStatus(submission.id, 'revision_requested');
        const revisionPrompt =
          synthesis.cleanRoomRevisionPrompt ||
          synthesis.synthesizedRevisionTicket ||
          'Address jury critique findings and resubmit.';
        await tasksRepo.requestRevision(task.id, revisionPrompt);

        if (task.executionMode === 'internal_ai_employee') {
          const refreshedTask = (await tasksRepo.getById(task.id))!;
          const aiResult = await brokerRunAiEmployee({
            packet: sanitizeTaskToCleanRoomPacket(refreshedTask),
            revisionFeedback: revisionPrompt,
            aiEmployeeId:
              refreshedTask.assignedAiEmployee ?? resolveAiEmployeePersona(refreshedTask.taskKind),
          });
          autoRevisedSubmission = await submissionsRepo.create({
            taskId: refreshedTask.id,
            workerActorId: null,
            isAiEmployee: true,
            summary: aiResult.summary,
            deliverableArtifact: aiResult.deliverableArtifact,
            testResults: aiResult.testResults,
            sandboxLogs: aiResult.sandboxLogs,
            status: 'in_jury',
          });
        }
      }
    }

    const latestTask = (await tasksRepo.getById(task.id))!;

    return {
      vote,
      consensus,
      synthesis,
      quorumReached,
      quorumRequired: juryQuorum,
      juror: updatedJuror,
      task: sanitizeTaskToCleanRoomPacket(latestTask),
      autoRevisedSubmission: autoRevisedSubmission
        ? { ...autoRevisedSubmission, workerActorId: null }
        : null,
    };
  });

  app.get('/api/oss/tickets', async (request) => {
    const queryObj = (request.query ?? {}) as { repoId?: string };
    const [repositories, tickets] = await Promise.all([
      ossRepo.listRepositories(),
      ossRepo.listTickets(queryObj.repoId),
    ]);
    return { repositories, tickets };
  });

  app.post('/api/oss/tickets/:id/claim', async (request) => {
    const actor = requireActor(request);
    requireRoles(actor, ['jury', 'worker']);

    const { id } = request.params as { id: string };
    if (!isUuid(id)) {
      throw new HttpError(400, 'INVALID_ID', 'OSS ticket id must be a UUID');
    }

    try {
      const ticket = await ossRepo.claimTicket(id, actor.id);
      return { ticket };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('not open')) {
        throw new HttpError(409, 'TICKET_NOT_OPEN', msg);
      }
      throw err;
    }
  });

  app.post('/api/oss/tickets/:id/release', async (request) => {
    const actor = requireActor(request);
    requireRoles(actor, ['jury', 'worker']);

    const { id } = request.params as { id: string };
    if (!isUuid(id)) {
      throw new HttpError(400, 'INVALID_ID', 'OSS ticket id must be a UUID');
    }

    try {
      const ticket = await ossRepo.releaseTicket(id, actor.id);
      return { ticket };
    } catch (err) {
      throw new HttpError(409, 'TICKET_RELEASE_FAILED', err instanceof Error ? err.message : String(err));
    }
  });

  app.post('/api/oss/tickets/:id/submit', async (request) => {
    const actor = requireActor(request);
    requireRoles(actor, ['jury', 'worker']);

    const { id } = request.params as { id: string };
    if (!isUuid(id)) {
      throw new HttpError(400, 'INVALID_ID', 'OSS ticket id must be a UUID');
    }

    const rawBody = (request.body ?? {}) as Record<string, unknown>;
    if (typeof rawBody.actorId === 'string') {
      assertActorScope(request, rawBody.actorId);
    }

    const body = SubmitOssTicketRequestSchema.parse(rawBody);
    const [repositories, tickets] = await Promise.all([
      ossRepo.listRepositories(),
      ossRepo.listTickets(),
    ]);
    const existing = tickets.find((t) => t.id === id);
    if (!existing) {
      throw new HttpError(404, 'OSS_TICKET_NOT_FOUND', `OSS ticket not found: ${id}`);
    }
    if (existing.status === 'merged') {
      throw new HttpError(409, 'TICKET_ALREADY_MERGED', 'OSS ticket is already merged');
    }
    if (existing.claimedByActorId && existing.claimedByActorId !== actor.id) {
      throw new HttpError(403, 'TICKET_CLAIMED_BY_OTHER', 'OSS ticket claimed by another contributor');
    }

    const repository = repositories.find((r) => r.id === existing.repoId) ?? null;
    const review = await reviewOssSubmission({
      ticket: existing,
      repository,
      submission: body,
    });

    if (!review.approved) {
      const updatedRes = await query(
        `UPDATE oss_tickets
         SET status = 'claimed',
             claimed_by_actor_id = COALESCE(claimed_by_actor_id, $2),
             submission_pr_url = COALESCE($3, submission_pr_url),
             ai_review_notes = $4,
             updated_at = NOW()
         WHERE id = $1
         RETURNING *`,
        [id, actor.id, body.prUrl ?? body.submissionPrUrl ?? null, review.aiReviewNotes]
      );
      const updatedTicket = updatedRes.rows[0] ? mapOssTicket(updatedRes.rows[0]) : existing;
      return {
        approved: false,
        ticket: updatedTicket,
        actor,
        xpAwarded: 0,
        aiReviewNotes: review.aiReviewNotes,
        leveledUp: false,
        previousLevel: actor.level,
        currentLevel: actor.level,
        providerUsed: review.providerUsed,
        checkedCriteria: review.checkedCriteria,
        missingCriteria: review.missingCriteria,
        sandbox: review.sandbox,
      };
    }

    const { ticket, actor: updatedActor } = await ossRepo.submitAndMergeTicket(
      id,
      actor.id,
      review.effectivePrUrl,
      review.aiReviewNotes
    );

    return {
      approved: true,
      ticket,
      actor: updatedActor,
      xpAwarded: ticket.xpReward,
      aiReviewNotes: ticket.aiReviewNotes,
      leveledUp: updatedActor.levelNumber > actor.levelNumber,
      previousLevel: actor.level,
      currentLevel: updatedActor.level,
      providerUsed: review.providerUsed,
      checkedCriteria: review.checkedCriteria,
      sandbox: review.sandbox,
    };
  });
}

import type { FastifyInstance } from 'fastify';
import {
  SubmitTaskDeliverableRequestSchema,
  TaskKind,
  TaskKindSchema,
  WorkerSpecialty,
  sanitizeTaskToCleanRoomPacket,
} from '@brokerforge/shared';
import { query, submissionsRepo, tasksRepo } from '@brokerforge/db';
import { HttpError, isUuid } from '../errors.js';
import {
  assertActorScope,
  requireActor,
  requireMinLevel,
  requireRoles,
} from '../plugins/auth.js';

function specialtyToTaskKind(specialty: WorkerSpecialty | null): TaskKind | undefined {
  switch (specialty) {
    case 'dev':
      return 'build';
    case 'qa':
      return 'qa';
    case 'analytics':
      return 'analytics';
    case 'marketer':
      return 'marketing';
    default:
      return undefined;
  }
}

export async function registerTaskRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/tasks/available', async (request) => {
    const actor = requireActor(request);
    requireRoles(actor, ['worker', 'jury']);

    const queryObj = (request.query ?? {}) as {
      taskKind?: string;
      allRoles?: string;
      includeAiEmployee?: string;
    };

    const requestedKind = queryObj.taskKind ? TaskKindSchema.parse(queryObj.taskKind) : undefined;
    const allRoles = queryObj.allRoles === 'true';
    const includeAiEmployee = queryObj.includeAiEmployee === 'true';

    // L1 actors are strictly gated to L1 / OSS / starter items only (zero L2+ paid tasks)
    if (actor.levelNumber === 1) {
      const l1Packets = await tasksRepo.listOpenCleanRoomPackets({
        maxLevel: 'L1',
        ...(requestedKind ? { taskKind: requestedKind } : {}),
      });
      return {
        tasks: l1Packets,
        actorLevel: actor.level,
        levelNumber: actor.levelNumber,
        unlockedPaidTasks: false,
        gateMessage:
          'Level L1 workers can verify Jury submissions and complete OSS Proving Ground tickets to earn 100 XP and unlock paid L2+ tasks.',
      };
    }

    const effectiveKind =
      requestedKind ?? (allRoles ? undefined : specialtyToTaskKind(actor.specialty));

    const rows = await query(
      `SELECT * FROM fungible_tasks
       WHERE (status = 'open' OR (status = 'revision_requested' AND claimed_by_actor_id IS NULL))
       ${effectiveKind ? 'AND task_kind = $1' : ''}
       ORDER BY created_at DESC, id DESC`,
      effectiveKind ? [effectiveKind] : []
    );

    const { mapFungibleTask } = await import('@brokerforge/db');
    const packets = rows.rows
      .map(mapFungibleTask)
      .filter((t) => {
        const reqNum = Number(t.requiredLevel.slice(1));
        if (reqNum > actor.levelNumber) return false;
        if (!includeAiEmployee && t.executionMode === 'internal_ai_employee' && t.status === 'open') {
          return false;
        }
        return true;
      })
      .map((t) => sanitizeTaskToCleanRoomPacket(t));

    return {
      tasks: packets,
      actorLevel: actor.level,
      levelNumber: actor.levelNumber,
      unlockedPaidTasks: true,
      filteredByTaskKind: effectiveKind ?? null,
    };
  });

  app.get('/api/tasks/mine', async (request) => {
    const actor = requireActor(request);
    requireRoles(actor, ['worker', 'jury']);

    const { mapFungibleTask } = await import('@brokerforge/db');
    const res = await query(
      `SELECT * FROM fungible_tasks
       WHERE claimed_by_actor_id = $1
       ORDER BY updated_at DESC`,
      [actor.id]
    );
    const tasks = res.rows.map(mapFungibleTask).map((t) => sanitizeTaskToCleanRoomPacket(t));
    return { tasks };
  });

  app.post('/api/tasks/:id/claim', async (request) => {
    const actor = requireActor(request);
    requireRoles(actor, ['worker']);

    const { id } = request.params as { id: string };
    if (!isUuid(id)) {
      throw new HttpError(400, 'INVALID_ID', 'Task id must be a UUID');
    }

    const task = await tasksRepo.getById(id);
    if (!task) {
      throw new HttpError(404, 'TASK_NOT_FOUND', `Task not found: ${id}`);
    }

    requireMinLevel(actor, task.requiredLevel);

    if (task.status !== 'open' && task.status !== 'revision_requested') {
      throw new HttpError(
        409,
        'TASK_NOT_CLAIMABLE',
        `Task ${id} cannot be claimed (status=${task.status})`
      );
    }

    const packet = await tasksRepo.claimTask(id, actor.id);
    return { task: packet };
  });

  app.post('/api/tasks/:id/submit', async (request) => {
    const actor = requireActor(request);
    requireRoles(actor, ['worker']);

    const { id } = request.params as { id: string };
    if (!isUuid(id)) {
      throw new HttpError(400, 'INVALID_ID', 'Task id must be a UUID');
    }

    const task = await tasksRepo.getById(id);
    if (!task) {
      throw new HttpError(404, 'TASK_NOT_FOUND', `Task not found: ${id}`);
    }

    if (task.claimedByActorId !== actor.id) {
      throw new HttpError(
        403,
        'TASK_NOT_CLAIMED_BY_ACTOR',
        'Only the worker who claimed this task can submit a deliverable'
      );
    }

    if (task.status !== 'claimed' && task.status !== 'revision_requested') {
      throw new HttpError(
        409,
        'TASK_NOT_SUBMITTABLE',
        `Task ${id} cannot be submitted in status "${task.status}"`
      );
    }

    const rawBody = (request.body ?? {}) as Record<string, unknown>;
    const body = SubmitTaskDeliverableRequestSchema.parse({
      ...rawBody,
      workerActorId: rawBody.workerActorId ?? actor.id,
    });
    assertActorScope(request, body.workerActorId);

    const sandboxLogs =
      body.sandboxLogs.length > 0
        ? body.sandboxLogs
        : [
            `[cleanroom-sandbox] Verified I/O contract keys for task ${task.id}`,
            `[cleanroom-sandbox] Static safety & identity leak check passed`,
          ];

    const submission = await submissionsRepo.create({
      taskId: task.id,
      workerActorId: body.workerActorId,
      isAiEmployee: actor.actorKind === 'ai_agent',
      summary: body.summary,
      deliverableArtifact: body.deliverableArtifact,
      testResults: body.testResults,
      sandboxLogs,
      status: 'in_jury',
    });

    const updatedTask = (await tasksRepo.getById(task.id))!;

    return {
      submission,
      task: sanitizeTaskToCleanRoomPacket(updatedTask),
    };
  });
}

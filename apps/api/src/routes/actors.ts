import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ActorRoleSchema, RegisterActorRequestSchema } from '@brokerforge/shared';
import { actorsRepo, ledgerRepo } from '@brokerforge/db';
import {
  assertActorScope,
  isAdminRequest,
  requireActor,
  signActorJwt,
} from '../plugins/auth.js';
import { HttpError, isUuid } from '../errors.js';

const LoginRequestSchema = z.object({
  apiKey: z.string().optional(),
  actorId: z.string().uuid().optional(),
  handle: z.string().min(2).optional(),
});

export async function registerActorRoutes(app: FastifyInstance): Promise<void> {
  app.post('/api/actors/register', async (request, reply) => {
    const body = RegisterActorRequestSchema.parse(request.body);
    const trimmedWallet = body.walletAddress?.trim() || null;
    if (trimmedWallet && !/^0x[a-fA-F0-9]{40}$/.test(trimmedWallet)) {
      throw new HttpError(
        400,
        'INVALID_WALLET_ADDRESS',
        'walletAddress must be a valid 40-hex EVM address (0x...)'
      );
    }
    const existing = await actorsRepo.getByHandle(body.handle);
    if (existing) {
      throw new HttpError(
        409,
        'ACTOR_HANDLE_EXISTS',
        `An actor with handle "${body.handle}" already exists`
      );
    }

    const { actor, rawApiKey } = await actorsRepo.create({
      handle: body.handle,
      displayName: body.displayName,
      actorKind: body.actorKind,
      roles: body.roles,
      specialty: body.specialty ?? null,
      walletAddress: trimmedWallet,
      level: 'L1',
      xp: 0,
    });

    const token = signActorJwt(actor);
    return reply.code(201).send({
      actor,
      apiKey: rawApiKey,
      rawApiKey,
      token,
    });
  });

  app.post('/api/actors/login', async (request) => {
    const body = LoginRequestSchema.parse(request.body);
    let actor = null;
    if (body.apiKey) {
      actor = await actorsRepo.getByApiKey(body.apiKey.trim());
      if (!actor) {
        throw new HttpError(401, 'INVALID_API_KEY', 'Invalid API key');
      }
    } else if (body.actorId) {
      actor = await actorsRepo.getById(body.actorId);
    } else if (body.handle) {
      actor = await actorsRepo.getByHandle(body.handle);
    } else {
      throw new HttpError(400, 'BAD_LOGIN_REQUEST', 'Provide apiKey, actorId, or handle');
    }

    if (!actor) {
      throw new HttpError(404, 'ACTOR_NOT_FOUND', 'Actor not found');
    }

    const token = signActorJwt(actor);
    return { actor, token };
  });

  app.get('/api/auth/me', async (request) => {
    const actor = requireActor(request);
    const [balanceCredits, balanceUsdc] = await Promise.all([
      ledgerRepo.getBalance(actor.id, 'CREDITS'),
      ledgerRepo.getBalance(actor.id, 'USDC'),
    ]);
    return {
      actor,
      authMethod: request.authMethod,
      balanceCredits,
      balanceUsdc,
    };
  });

  app.get('/api/actors', async (request) => {
    const queryObj = (request.query ?? {}) as { role?: string };
    const role = queryObj.role ? ActorRoleSchema.parse(queryObj.role) : undefined;
    const actors = await actorsRepo.list(role);
    return { actors };
  });

  app.get('/api/actors/:id', async (request) => {
    const { id } = request.params as { id: string };
    if (!isUuid(id)) {
      throw new HttpError(400, 'INVALID_ID', 'Actor id must be a UUID');
    }
    const actor = await actorsRepo.getById(id);
    if (!actor) {
      throw new HttpError(404, 'ACTOR_NOT_FOUND', `Actor not found: ${id}`);
    }
    return { actor };
  });

  app.post('/api/actors/:id/api-key', async (request) => {
    const { id } = request.params as { id: string };
    if (!isUuid(id)) {
      throw new HttpError(400, 'INVALID_ID', 'Actor id must be a UUID');
    }
    if (!isAdminRequest(request)) {
      assertActorScope(request, id);
    }
    const { actor, rawApiKey } = await actorsRepo.rotateApiKey(id);
    return {
      actor,
      apiKey: rawApiKey,
      rawApiKey,
    };
  });

  app.get('/api/actors/:id/ledger', async (request) => {
    const { id } = request.params as { id: string };
    if (!isUuid(id)) {
      throw new HttpError(400, 'INVALID_ID', 'Actor id must be a UUID');
    }
    if (!isAdminRequest(request)) {
      assertActorScope(request, id);
    }
    const existing = await actorsRepo.getById(id);
    if (!existing) {
      throw new HttpError(404, 'ACTOR_NOT_FOUND', `Actor not found: ${id}`);
    }
    const [balanceCredits, balanceUsdc, entries] = await Promise.all([
      ledgerRepo.getBalance(id, 'CREDITS'),
      ledgerRepo.getBalance(id, 'USDC'),
      ledgerRepo.listForActor(id, 50),
    ]);
    return {
      actorId: id,
      balanceCredits,
      balanceUsdc,
      entries,
    };
  });
}

import crypto from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  ActorPublic,
  ActorRole,
  TrustLevel,
  levelToNumber,
} from '@brokerforge/shared';
import { actorsRepo, hashApiKey } from '@brokerforge/db';
import { getConfig } from '../config.js';
import { HttpError, isUuid } from '../errors.js';

export type AuthMethod = 'api_key' | 'jwt' | 'actor_header' | 'none';

declare module 'fastify' {
  interface FastifyRequest {
    actor: ActorPublic | null;
    authMethod: AuthMethod;
  }
}

interface JwtPayload {
  sub: string;
  handle: string;
  roles: ActorRole[];
  iat: number;
  exp: number;
}

function base64UrlEncode(input: Buffer | string): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function base64UrlDecode(input: string): Buffer {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const pad = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
  return Buffer.from(normalized + pad, 'base64');
}

export function signActorJwt(actor: ActorPublic, ttlSeconds = 86_400): string {
  const { jwtSecret } = getConfig();
  const now = Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = base64UrlEncode(
    JSON.stringify({
      sub: actor.id,
      handle: actor.handle,
      roles: actor.roles,
      iat: now,
      exp: now + ttlSeconds,
    } satisfies JwtPayload)
  );
  const signingInput = `${header}.${payload}`;
  const signature = base64UrlEncode(
    crypto.createHmac('sha256', jwtSecret).update(signingInput).digest()
  );
  return `${signingInput}.${signature}`;
}

export function verifyActorJwt(token: string): JwtPayload | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [headerB64, payloadB64, sigB64] = parts;
  const { jwtSecret } = getConfig();
  const signingInput = `${headerB64}.${payloadB64}`;
  const expectedSig = base64UrlEncode(
    crypto.createHmac('sha256', jwtSecret).update(signingInput).digest()
  );

  const expectedBuf = Buffer.from(expectedSig);
  const actualBuf = Buffer.from(sigB64);
  if (expectedBuf.length !== actualBuf.length || !crypto.timingSafeEqual(expectedBuf, actualBuf)) {
    return null;
  }

  try {
    const parsed = JSON.parse(base64UrlDecode(payloadB64).toString('utf8')) as JwtPayload;
    const now = Math.floor(Date.now() / 1000);
    if (!parsed.sub || typeof parsed.exp !== 'number' || parsed.exp < now) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

async function resolveActorByApiKey(rawKey: string): Promise<ActorPublic> {
  const trimmed = rawKey.trim();
  if (!trimmed.startsWith('bf_') || hashApiKey(trimmed).length !== 64) {
    throw new HttpError(401, 'INVALID_API_KEY', 'Malformed or invalid Agent API key');
  }
  const actor = await actorsRepo.getByApiKey(trimmed);
  if (!actor) {
    throw new HttpError(401, 'INVALID_API_KEY', 'Agent API key not recognized');
  }
  return actor;
}

export async function authenticateRequest(request: FastifyRequest): Promise<void> {
  request.actor = null;
  request.authMethod = 'none';

  const apiKeyHeader = request.headers['x-api-key'];
  if (typeof apiKeyHeader === 'string' && apiKeyHeader.trim().length > 0) {
    request.actor = await resolveActorByApiKey(apiKeyHeader);
    request.authMethod = 'api_key';
    return;
  }

  const authHeader = request.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.toLowerCase().startsWith('bearer ')) {
    const token = authHeader.slice(7).trim();
    if (!token) {
      throw new HttpError(401, 'EMPTY_BEARER_TOKEN', 'Bearer token is empty');
    }

    if (token.startsWith('bf_')) {
      request.actor = await resolveActorByApiKey(token);
      request.authMethod = 'api_key';
      return;
    }

    const jwtPayload = verifyActorJwt(token);
    if (jwtPayload) {
      const actor = await actorsRepo.getById(jwtPayload.sub);
      if (!actor) {
        throw new HttpError(401, 'ACTOR_NOT_FOUND', 'JWT subject actor does not exist');
      }
      request.actor = actor;
      request.authMethod = 'jwt';
      return;
    }

    if (isUuid(token)) {
      const actor = await actorsRepo.getById(token);
      if (!actor) {
        throw new HttpError(401, 'ACTOR_NOT_FOUND', 'Bearer actor UUID does not exist');
      }
      request.actor = actor;
      request.authMethod = 'actor_header';
      return;
    }

    throw new HttpError(401, 'INVALID_TOKEN', 'Invalid or expired Bearer token');
  }

  const actorIdHeader = request.headers['x-actor-id'];
  if (typeof actorIdHeader === 'string' && actorIdHeader.trim().length > 0) {
    const actorId = actorIdHeader.trim();
    if (!isUuid(actorId)) {
      throw new HttpError(401, 'INVALID_ACTOR_ID', 'x-actor-id must be a valid UUID');
    }
    const actor = await actorsRepo.getById(actorId);
    if (!actor) {
      throw new HttpError(401, 'ACTOR_NOT_FOUND', `Actor not found for x-actor-id=${actorId}`);
    }
    request.actor = actor;
    request.authMethod = 'actor_header';
  }
}

export function registerAuthPlugin(app: FastifyInstance): void {
  app.decorateRequest('actor', null);
  app.decorateRequest('authMethod', 'none');
  app.addHook('onRequest', authenticateRequest);
}

export function requireActor(request: FastifyRequest): ActorPublic {
  if (!request.actor) {
    throw new HttpError(
      401,
      'UNAUTHORIZED',
      'Authentication required: provide x-api-key (bf_...), Authorization: Bearer <jwt|key>, or x-actor-id'
    );
  }
  return request.actor;
}

export function requireRoles(actor: ActorPublic, allowedRoles: ActorRole[]): void {
  const hasRole = actor.roles.some((r) => allowedRoles.includes(r));
  if (!hasRole) {
    throw new HttpError(
      403,
      'FORBIDDEN_ROLE',
      `Actor @${actor.handle} lacks required role (${allowedRoles.join(' | ')}); current roles: [${actor.roles.join(', ')}]`
    );
  }
}

export function requireMinLevel(actor: ActorPublic, requiredLevel: TrustLevel): void {
  if (actor.levelNumber < levelToNumber(requiredLevel)) {
    throw new HttpError(
      403,
      'INSUFFICIENT_TRUST_LEVEL',
      `Trust level ${actor.level} cannot access ${requiredLevel} tasks. Complete L1 Jury votes or OSS Proving Ground tickets to reach L2 (100 XP).`,
      { currentLevel: actor.level, requiredLevel, currentXp: actor.xp }
    );
  }
}

export function isAdminRequest(request: FastifyRequest): boolean {
  const { adminKey } = getConfig();
  const header = request.headers['x-admin-key'];
  return Boolean(adminKey && typeof header === 'string' && header === adminKey);
}

export function assertActorScope(request: FastifyRequest, targetActorId: string): ActorPublic {
  if (isAdminRequest(request)) {
    if (request.actor) return request.actor;
  }
  const actor = requireActor(request);
  if (actor.id !== targetActorId && !isAdminRequest(request)) {
    throw new HttpError(
      403,
      'ACTOR_SCOPE_MISMATCH',
      `Authenticated actor ${actor.id} cannot act on behalf of ${targetActorId}`
    );
  }
  return actor;
}

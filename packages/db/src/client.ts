import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import { Pool, PoolClient, QueryResult, QueryResultRow } from 'pg';

const DEFAULT_DATABASE_URL = 'postgresql://brokerforge:brokerforge@localhost:5432/brokerforge';

let envLoaded = false;
export function loadMonorepoEnv(): void {
  if (envLoaded) return;
  envLoaded = true;
  if (process.env.DATABASE_URL) return;

  const candidates = [
    path.resolve(process.cwd(), '.env'),
    path.resolve(process.cwd(), '../.env'),
    path.resolve(process.cwd(), '../../.env'),
    path.resolve(process.cwd(), '../../../.env'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      dotenv.config({ path: candidate });
      if (process.env.DATABASE_URL) return;
    }
  }
}

export function getDatabaseUrl(): string {
  loadMonorepoEnv();
  return process.env.DATABASE_URL || DEFAULT_DATABASE_URL;
}

let sharedPool: Pool | null = null;

export function getPool(): Pool {
  if (!sharedPool) {
    sharedPool = new Pool({
      connectionString: getDatabaseUrl(),
      max: 15,
      idleTimeoutMillis: 30000,
    });
    sharedPool.on('error', (err) => {
      console.error('[brokerforge/db] idle pg pool client error:', err.message);
    });
  }
  return sharedPool;
}

export async function closePool(): Promise<void> {
  if (sharedPool) {
    await sharedPool.end();
    sharedPool = null;
  }
}

export async function query<T extends QueryResultRow = QueryResultRow>(
  sql: string,
  params: unknown[] = [],
  client?: PoolClient
): Promise<QueryResult<T>> {
  if (client) {
    return client.query<T>(sql, params);
  }
  return getPool().query<T>(sql, params);
}

export async function withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export function computeSha256Hex(input: string | Buffer): string {
  return '0x' + crypto.createHash('sha256').update(input).digest('hex');
}

export function hashApiKey(rawKey: string): string {
  return crypto.createHash('sha256').update(rawKey).digest('hex');
}

function computeHashedEmbedding(text: string, dims: number): number[] {
  const vec = new Array<number>(dims).fill(0);
  const tokens = text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2);

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    const h = crypto.createHash('sha256').update(token).digest();
    const idx1 = h[0] % dims;
    const idx2 = h[1] % dims;
    const sign1 = (h[2] & 1) === 0 ? 1 : -1;
    const sign2 = (h[3] & 1) === 0 ? 1 : -1;
    vec[idx1] += sign1 * 1.0;
    vec[idx2] += sign2 * 0.5;

    if (i + 1 < tokens.length) {
      const bigram = `${token}_${tokens[i + 1]}`;
      const hb = crypto.createHash('sha256').update(bigram).digest();
      vec[hb[0] % dims] += ((hb[1] & 1) === 0 ? 1 : -1) * 0.75;
    }
  }

  const norm = Math.sqrt(vec.reduce((acc, v) => acc + v * v, 0)) || 1;
  return vec.map((v) => Number((v / norm).toFixed(6)));
}

/**
 * Deterministic 64-dim unit embedding kept for unit compatibility.
 */
export function computeTextEmbedding64(text: string): number[] {
  return computeHashedEmbedding(text, 64);
}

/**
 * Deterministic 128-dim unit embedding for pgvector semantic uniqueness checks.
 * Can be superseded by remote OpenRouter embeddings when available without changing schema.
 */
export function computeTextEmbedding128(text: string): number[] {
  return computeHashedEmbedding(text, 128);
}

export function formatPgVector(vec: number[]): string {
  return `[${vec.join(',')}]`;
}

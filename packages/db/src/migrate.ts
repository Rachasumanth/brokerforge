import fs from 'node:fs';
import path from 'node:path';
import { getPool, query, withTransaction } from './client.js';

function resolveMigrationsDir(): string {
  const candidates: string[] = [];
  if (typeof __dirname !== 'undefined') {
    candidates.push(path.resolve(__dirname, 'migrations'));
    candidates.push(path.resolve(__dirname, '../migrations'));
    candidates.push(path.resolve(__dirname, '../../src/migrations'));
  }

  let cursor = process.cwd();
  for (let i = 0; i < 5; i++) {
    candidates.push(path.join(cursor, 'src/migrations'));
    candidates.push(path.join(cursor, 'dist/migrations'));
    candidates.push(path.join(cursor, 'packages/db/src/migrations'));
    candidates.push(path.join(cursor, 'packages/db/dist/migrations'));
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }

  for (const dir of candidates) {
    if (fs.existsSync(dir) && fs.readdirSync(dir).some((f) => f.endsWith('.sql'))) {
      return dir;
    }
  }
  throw new Error(`Could not locate SQL migrations directory. Checked: ${candidates.join(', ')}`);
}

export async function runMigrations(): Promise<string[]> {
  const migrationsDir = resolveMigrationsDir();
  const files = fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  await query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id SERIAL PRIMARY KEY,
      name TEXT UNIQUE NOT NULL,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  const appliedRes = await query<{ name: string }>('SELECT name FROM schema_migrations');
  const appliedSet = new Set(appliedRes.rows.map((r) => r.name));
  const newlyApplied: string[] = [];

  for (const file of files) {
    if (appliedSet.has(file)) continue;
    const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
    await withTransaction(async (client) => {
      await client.query(sql);
      await client.query('INSERT INTO schema_migrations (name) VALUES ($1) ON CONFLICT (name) DO NOTHING', [file]);
    });
    newlyApplied.push(file);
  }

  return newlyApplied;
}

export async function resetDatabase(): Promise<void> {
  const pool = getPool();
  await pool.query(`
    DROP TABLE IF EXISTS broker_chat_messages CASCADE;
    DROP TABLE IF EXISTS broker_chats CASCADE;
    DROP TABLE IF EXISTS provenance_certificates CASCADE;
    DROP TABLE IF EXISTS oss_tickets CASCADE;
    DROP TABLE IF EXISTS oss_repositories CASCADE;
    DROP TABLE IF EXISTS jury_votes CASCADE;
    DROP TABLE IF EXISTS task_submissions CASCADE;
    DROP TABLE IF EXISTS fungible_tasks CASCADE;
    DROP TABLE IF EXISTS projects CASCADE;
    DROP TABLE IF EXISTS idea_unlocks CASCADE;
    DROP TABLE IF EXISTS vault_ideas CASCADE;
    DROP TABLE IF EXISTS credits_ledger CASCADE;
    DROP TABLE IF EXISTS actors CASCADE;
    DROP TABLE IF EXISTS schema_migrations CASCADE;
  `);
  await runMigrations();
}

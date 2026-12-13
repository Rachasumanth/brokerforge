import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  actorsRepo,
  closePool,
  ideasRepo,
  ledgerRepo,
  ossRepo,
  query,
  runMigrations,
  SEED_IDS,
  seedDatabase,
  submissionsRepo,
  tasksRepo,
} from './index.js';

describe('@brokerforge/db integration', () => {
  beforeAll(async () => {
    await runMigrations();
    await seedDatabase();
  });

  afterAll(async () => {
    await query("DELETE FROM actors WHERE handle LIKE 'test_vitest_%'");
    await closePool();
  });

  it('seeds idempotently without duplicating demo records', async () => {
    const first = await seedDatabase();
    const second = await seedDatabase();
    expect(second.ideasSeeded).toBe(first.ideasSeeded);
    expect(second.ideasSeeded).toBeGreaterThanOrEqual(4);
    expect(second.ossReposSeeded).toBeGreaterThanOrEqual(2);
    expect(second.ossTicketsSeeded).toBeGreaterThanOrEqual(4);
    expect(second.jurySubmissionsSeeded).toBeGreaterThanOrEqual(1);
  });

  it('finds semantically similar vault ideas via pgvector cosine distance', async () => {
    const matches = await ideasRepo.findSimilarByEmbedding(
      'webhook HMAC signature replay dead-letter queue for APIs',
      3
    );
    expect(matches.length).toBeGreaterThan(0);
    expect(matches[0].idea.id).toBe(SEED_IDS.ideas.devtoolsWebhookReplay);
    expect(matches[0].similarity).toBeGreaterThan(0.1);
  });

  it('returns clean-room packets with zero peer worker identities', async () => {
    const packets = await tasksRepo.listOpenCleanRoomPackets();
    expect(packets.length).toBeGreaterThan(0);
    for (const p of packets) {
      expect((p as Record<string, unknown>).claimedByActorId).toBeUndefined();
      expect((p as Record<string, unknown>).assignedAiEmployee).toBeUndefined();
    }
  });

  it('records atomic ledger mutations and promotes L1 actor XP cleanly', async () => {
    const { actor, rawApiKey } = await actorsRepo.create({
      handle: `test_vitest_${Date.now()}`,
      displayName: 'Test Vitest Juror',
      actorKind: 'ai_agent',
      roles: ['jury', 'worker'],
      specialty: 'qa',
      level: 'L1',
      xp: 80,
    });

    const foundByKey = await actorsRepo.getByApiKey(rawApiKey);
    expect(foundByKey?.id).toBe(actor.id);

    const entry = await ledgerRepo.recordEntry({
      actorId: actor.id,
      entryType: 'credits_grant',
      currency: 'CREDITS',
      deltaAmount: 50,
      note: 'Test grant',
    });
    expect(entry.balanceAfter).toBe(50);

    const promoted = await actorsRepo.awardXpAndLevel(actor.id, 30, 5);
    expect(promoted.xp).toBe(110);
    expect(promoted.level).toBe('L2');

    const repos = await ossRepo.listRepositories();
    expect(repos.length).toBeGreaterThanOrEqual(2);
    const pendingJury = await submissionsRepo.listPendingJury();
    expect(pendingJury.length).toBeGreaterThanOrEqual(1);
  });

  it('preserves deterministic actor ordering after MVCC updates on shared created_at', async () => {
    const firstId = '11111111-1111-4111-8111-000000000001';
    const secondId = '11111111-1111-4111-8111-000000000002';
    const ts = Date.now();
    await query(
      `INSERT INTO actors (id, handle, display_name, actor_kind, roles, level, level_number, xp, reputation_score)
       VALUES
         ($1, $3, 'Test Buyer A', 'human', ARRAY['buyer'], 'L2', 2, 100, 80),
         ($2, $4, 'Test Buyer B', 'ai_agent', ARRAY['buyer'], 'L2', 2, 100, 80)
       ON CONFLICT (id) DO NOTHING`,
      [firstId, secondId, `test_vitest_order_a_${ts}`, `test_vitest_order_b_${ts}`]
    );

    // Update the first row to force MVCC heap tuple movement
    await actorsRepo.awardXpAndLevel(firstId, 10, 1);

    const buyers = await actorsRepo.list('buyer');
    const aIdx = buyers.findIndex((b) => b.id === firstId);
    const bIdx = buyers.findIndex((b) => b.id === secondId);
    expect(aIdx).toBeGreaterThanOrEqual(0);
    expect(bIdx).toBeGreaterThan(aIdx);
  });
});

import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import {
  closePool,
  DEMO_API_KEYS,
  query,
  runMigrations,
  SEED_IDS,
  seedDatabase,
} from '@brokerforge/db';
import { buildServer } from './server.js';

describe('@brokerforge/api integration & E2E', () => {
  let app: FastifyInstance;
  const createdActorHandles: string[] = [];
  const createdOssTicketIds: string[] = [];

  beforeAll(async () => {
    await runMigrations();
    await seedDatabase();
    app = await buildServer();
    await app.ready();
  });

  afterAll(async () => {
    if (createdOssTicketIds.length > 0) {
      await query('DELETE FROM oss_tickets WHERE id = ANY($1::uuid[])', [createdOssTicketIds]);
    }
    await query(
      `DELETE FROM provenance_certificates WHERE buyer_id IN (SELECT id FROM actors WHERE handle LIKE 'sim_%' OR handle = ANY($1::text[]))`,
      [createdActorHandles]
    );
    await query(
      `DELETE FROM projects WHERE buyer_id IN (SELECT id FROM actors WHERE handle LIKE 'sim_%' OR handle = ANY($1::text[]))`,
      [createdActorHandles]
    );
    await query(
      `DELETE FROM vault_ideas WHERE ideator_id IN (SELECT id FROM actors WHERE handle LIKE 'sim_%' OR handle = ANY($1::text[]))`,
      [createdActorHandles]
    );
    if (createdActorHandles.length > 0) {
      await query('DELETE FROM actors WHERE handle = ANY($1::text[])', [createdActorHandles]);
    }
    await query("DELETE FROM actors WHERE handle LIKE 'sim_%'");
    await app.close();
    await closePool();
  });

  it('exposes /health with Postgres, LLM, and EVM status plus /openapi.json', async () => {
    const healthRes = await app.inject({ method: 'GET', url: '/health' });
    expect(healthRes.statusCode).toBe(200);
    const health = healthRes.json();
    expect(health.ok).toBe(true);
    expect(health.postgres.ok).toBe(true);
    expect(health.llm.fallbackAvailable).toBe(true);
    expect(Array.isArray(health.llm.providers)).toBe(true);
    expect(health.evm.enabled).toBe(true);
    expect(health.evm.connected).toBe(true);
    expect(health.evm.chainId).toBe(31337);

    const specRes = await app.inject({ method: 'GET', url: '/openapi.json' });
    expect(specRes.statusCode).toBe(200);
    expect(specRes.json().openapi).toBe('3.0.3');

    const docsRes = await app.inject({ method: 'GET', url: '/docs' });
    expect(docsRes.statusCode).toBe(200);
  });

  it('supports unified human/agent auth (x-api-key, Bearer JWT, x-actor-id) and key rotation without exposing hashes', async () => {
    const nonce = crypto.randomBytes(3).toString('hex');
    const handle = `test_api_agent_${nonce}`;
    createdActorHandles.push(handle);

    const regRes = await app.inject({
      method: 'POST',
      url: '/api/actors/register',
      payload: {
        handle,
        displayName: 'API Test Agent',
        actorKind: 'ai_agent',
        roles: ['ideator', 'worker', 'jury'],
        specialty: 'dev',
      },
    });
    expect(regRes.statusCode).toBe(201);
    const regBody = regRes.json();
    expect(regBody.apiKey.startsWith('bf_agent_')).toBe(true);
    expect(typeof regBody.token).toBe('string');
    expect(regBody.actor.level).toBe('L1');
    expect(regBody.actor.apiKeyHash).toBeUndefined();

    // Auth via x-api-key
    const meKey = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { 'x-api-key': regBody.apiKey },
    });
    expect(meKey.statusCode).toBe(200);
    expect(meKey.json().authMethod).toBe('api_key');

    // Auth via JWT Bearer
    const meJwt = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { authorization: `Bearer ${regBody.token}` },
    });
    expect(meJwt.statusCode).toBe(200);
    expect(meJwt.json().authMethod).toBe('jwt');

    // Auth via x-actor-id
    const meHeader = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { 'x-actor-id': regBody.actor.id },
    });
    expect(meHeader.statusCode).toBe(200);
    expect(meHeader.json().authMethod).toBe('actor_header');

    // Reject unauthenticated & invalid key
    const unauth = await app.inject({ method: 'GET', url: '/api/auth/me' });
    expect(unauth.statusCode).toBe(401);
    const badKey = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { 'x-api-key': 'bf_invalid_000' },
    });
    expect(badKey.statusCode).toBe(401);

    // Rotate API key and verify old key stops working
    const rotateRes = await app.inject({
      method: 'POST',
      url: `/api/actors/${regBody.actor.id}/api-key`,
      headers: { 'x-actor-id': regBody.actor.id },
    });
    expect(rotateRes.statusCode).toBe(200);
    const rotatedKey = rotateRes.json().apiKey;
    expect(rotatedKey).not.toBe(regBody.apiKey);

    const oldKeyRes = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { 'x-api-key': regBody.apiKey },
    });
    expect(oldKeyRes.statusCode).toBe(401);

    const newKeyRes = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { 'x-api-key': rotatedKey },
    });
    expect(newKeyRes.statusCode).toBe(200);

    // List actors omits apiKeyHash
    const listRes = await app.inject({ method: 'GET', url: '/api/actors' });
    expect(listRes.statusCode).toBe(200);
    for (const a of listRes.json().actors) {
      expect(a.apiKeyHash).toBeUndefined();
    }
  });

  it('audits ideas (spam rejection, duplicate detection, instant bounty) and isolates GET /api/ideas/mine', async () => {
    const nonce = crypto.randomBytes(3).toString('hex');
    const ideatorA = `test_ideator_a_${nonce}`;
    const ideatorB = `test_ideator_b_${nonce}`;
    createdActorHandles.push(ideatorA, ideatorB);

    const regA = await app.inject({
      method: 'POST',
      url: '/api/actors/register',
      payload: { handle: ideatorA, displayName: 'Ideator A', actorKind: 'human', roles: ['ideator'] },
    });
    const regB = await app.inject({
      method: 'POST',
      url: '/api/actors/register',
      payload: { handle: ideatorB, displayName: 'Ideator B', actorKind: 'ai_agent', roles: ['ideator'] },
    });
    const keyA = regA.json().apiKey;
    const keyB = regB.json().apiKey;

    // Spam idea
    const spamRes = await app.inject({
      method: 'POST',
      url: '/api/ideas',
      headers: { 'x-api-key': keyA },
      payload: {
        ideatorId: regA.json().actor.id,
        title: 'test test test free money',
        problemStatement: 'lorem ipsum test test test asdf qwerty',
        fullDescription: 'lorem ipsum dolor sit amet free money asdf qwerty test test test',
        domain: 'fintech',
        targetAudience: 'anyone',
        techHints: [],
      },
    });
    expect(spamRes.statusCode).toBe(201);
    expect(spamRes.json().idea.bountyStatus).toBe('rejected_spam');
    expect(spamRes.json().bountyEntry).toBeNull();

    // Duplicate against seeded webhook replay firewall idea
    const dupRes = await app.inject({
      method: 'POST',
      url: '/api/ideas',
      headers: { 'x-api-key': keyA },
      payload: {
        ideatorId: regA.json().actor.id,
        title: 'Deterministic Webhook Dead-Letter & Signature Replay Firewall',
        problemStatement:
          'Teams lose billing/sync state during brief API outages and cannot safely replay encrypted webhook events in staging.',
        fullDescription:
          'An edge-deployable webhook relay that verifies provider HMAC signatures, deduplicates burst retries via idempotency keys, stores encrypted dead-letter snapshots, and lets engineering teams replay production webhook sequences safely against staging environments with PII field masking.',
        domain: 'devtools',
        targetAudience: 'B2B API teams running Stripe, GitHub, and Shopify integrations',
        techHints: ['Fastify', 'PostgreSQL', 'HMAC-SHA256'],
      },
    });
    expect(dupRes.statusCode).toBe(201);
    expect(dupRes.json().idea.bountyStatus).toBe('rejected_duplicate');

    // Novel technical idea -> instant conditional bounty
    const uniqueRes = await app.inject({
      method: 'POST',
      url: '/api/ideas',
      headers: { 'x-api-key': keyA },
      payload: {
        ideatorId: regA.json().actor.id,
        title: `Maritime Bunker Fuel Carbon Intensity Verifier ${nonce}`,
        problemStatement:
          'Commercial cargo fleet operators struggle to reconcile EU FuelEU Maritime lifecycle carbon emissions certificates across bunker fuel delivery notes.',
        fullDescription:
          'Builds an offline-first vessel telemetry and bunker delivery note (BDN) verifier that validates laboratory sulfur/carbon assay PDFs against ISO-8217 bounds, computes EU ETS voyage allowances deterministically, and issues signed audit bundles.',
        domain: 'climatetech',
        targetAudience: 'Maritime chartering desks and fleet compliance teams',
        techHints: ['TypeScript', 'PostgreSQL', 'ISO-8217 Rules', 'Ed25519 Receipts'],
      },
    });
    expect(uniqueRes.statusCode).toBe(201);
    expect(uniqueRes.json().idea.bountyStatus).toBe('conditional_bounty_issued');
    expect(uniqueRes.json().bountyEntry.deltaAmount).toBeGreaterThan(0);
    expect(uniqueRes.json().balanceCredits).toBeGreaterThan(0);

    // Ideator B sees zero of Ideator A's ideas
    const mineB = await app.inject({
      method: 'GET',
      url: '/api/ideas/mine',
      headers: { 'x-api-key': keyB },
    });
    expect(mineB.statusCode).toBe(200);
    expect(mineB.json().ideas.length).toBe(0);
  }, 45_000);

  it('enforces L1 vs L2+ level-gating, clean-room isolation, and OSS L1 -> L2 promotion', async () => {
    const nonce = crypto.randomBytes(3).toString('hex');
    const handle = `test_l1_climber_${nonce}`;
    createdActorHandles.push(handle);

    const reg = await app.inject({
      method: 'POST',
      url: '/api/actors/register',
      payload: {
        handle,
        displayName: 'L1 Climber',
        actorKind: 'human',
        roles: ['worker', 'jury'],
        specialty: 'dev',
      },
    });
    const l1Key = reg.json().apiKey;

    // L1 sees no L2+ paid tasks
    const l1Avail = await app.inject({
      method: 'GET',
      url: '/api/tasks/available',
      headers: { 'x-api-key': l1Key },
    });
    expect(l1Avail.statusCode).toBe(200);
    expect(l1Avail.json().unlockedPaidTasks).toBe(false);
    expect(l1Avail.json().tasks.length).toBe(0);

    // L1 cannot claim seeded L2 QA task
    const claimDenied = await app.inject({
      method: 'POST',
      url: `/api/tasks/${SEED_IDS.tasks.qaReplaySuite}/claim`,
      headers: { 'x-api-key': l1Key },
    });
    expect(claimDenied.statusCode).toBe(403);
    expect(claimDenied.json().code).toBe('INSUFFICIENT_TRUST_LEVEL');

    // L3 worker sees clean-room packets with zero peer identities
    const l3Avail = await app.inject({
      method: 'GET',
      url: '/api/tasks/available?allRoles=true',
      headers: { 'x-api-key': DEMO_API_KEYS.workerDevL3 },
    });
    expect(l3Avail.statusCode).toBe(200);
    expect(l3Avail.json().unlockedPaidTasks).toBe(true);
    expect(l3Avail.json().tasks.length).toBeGreaterThan(0);
    for (const t of l3Avail.json().tasks) {
      expect(t.claimedByActorId).toBeUndefined();
      expect(t.assignedAiEmployee).toBeUndefined();
    }

    // Create a temporary OSS ticket worth 110 XP so our L1 climber promotes to L2 cleanly
    const tempTicketId = crypto.randomUUID();
    createdOssTicketIds.push(tempTicketId);
    await query(
      `INSERT INTO oss_tickets (
        id, repo_id, title, description, acceptance_criteria,
        required_level, xp_reward, bounty_credits, status
      ) VALUES ($1, $2, 'Vitest OSS Proving Ticket', 'Add deterministic timeout guard', '["Passes vitest"]'::jsonb, 'L1', 110, 25, 'open')`,
      [tempTicketId, SEED_IDS.ossRepos.sdkTs]
    );

    const claimOss = await app.inject({
      method: 'POST',
      url: `/api/oss/tickets/${tempTicketId}/claim`,
      headers: { 'x-api-key': l1Key },
    });
    expect(claimOss.statusCode).toBe(200);

    const submitOss = await app.inject({
      method: 'POST',
      url: `/api/oss/tickets/${tempTicketId}/submit`,
      headers: { 'x-api-key': l1Key },
      payload: {
        prUrl: 'https://github.com/brokerforge/sdk-ts/pull/999',
        summary: 'Implemented timeout guard and unit tests',
      },
    });
    expect(submitOss.statusCode).toBe(200);
    expect(submitOss.json().leveledUp).toBe(true);
    expect(submitOss.json().currentLevel).toBe('L2');

    // Now promoted L2 worker sees L2 paid tasks!
    const l2Avail = await app.inject({
      method: 'GET',
      url: '/api/tasks/available?allRoles=true',
      headers: { 'x-api-key': l1Key },
    });
    expect(l2Avail.statusCode).toBe(200);
    expect(l2Avail.json().unlockedPaidTasks).toBe(true);
    expect(l2Avail.json().tasks.some((t: { requiredLevel: string }) => t.requiredLevel === 'L2')).toBe(
      true
    );
  });

  it('supports raw_idea purchase settlement on EVM + off-chain fallback + jury revision ticket + benchmark compare', async () => {
    const nonce = crypto.randomBytes(3).toString('hex');
    const buyerHandle = `test_raw_buyer_${nonce}`;
    const ideatorHandle = `test_raw_ideator_${nonce}`;
    createdActorHandles.push(buyerHandle, ideatorHandle);

    const ideatorReg = await app.inject({
      method: 'POST',
      url: '/api/actors/register',
      payload: { handle: ideatorHandle, displayName: 'Raw Idea Ideator', actorKind: 'human', roles: ['ideator'] },
    });
    const ideatorKey = ideatorReg.json().apiKey;
    const ideatorId = ideatorReg.json().actor.id;

    const ideaRes = await app.inject({
      method: 'POST',
      url: '/api/ideas',
      headers: { 'x-api-key': ideatorKey },
      payload: {
        ideatorId,
        title: `Cross-Border Customs Tariff Differential Hedger ${nonce}`,
        problemStatement:
          'Mid-market hardware importers lose 4-9% margin to surprise HS-code tariff reclassifications between purchase order and port clearance.',
        fullDescription:
          'Predicts HS-code reclassification risk from bill-of-lading descriptions, reserves micro-hedged customs escrow buffers, and exports CBP audit packets.',
        domain: 'fintech',
        targetAudience: 'Hardware supply chain CFOs and freight forwarders',
        techHints: ['TypeScript', 'PostgreSQL', 'Tariff Rules Engine'],
      },
    });
    expect(ideaRes.statusCode).toBe(201);
    const createdIdeaId = ideaRes.json().idea.id;

    const reg = await app.inject({
      method: 'POST',
      url: '/api/actors/register',
      payload: { handle: buyerHandle, displayName: 'Raw Idea Buyer', actorKind: 'human', roles: ['buyer'] },
    });
    const buyerKey = reg.json().apiKey;
    const buyerId = reg.json().actor.id;

    await app.inject({
      method: 'POST',
      url: '/api/buyer/credits/topup',
      headers: { 'x-api-key': buyerKey },
      payload: { actorId: buyerId, creditsAmount: 300, planName: 'test_pack' },
    });

    const disc = await app.inject({
      method: 'POST',
      url: '/api/buyer/discover',
      headers: { 'x-api-key': buyerKey },
      payload: {
        buyerId,
        goal: 'tariff reclassification margin hedging for hardware importers',
        budgetUsd: 700,
        timelineDays: 7,
        domain: 'fintech',
        desiredAsset: 'raw_idea',
      },
    });
    expect(disc.statusCode).toBe(200);
    const matches = disc.json().matches;
    expect(matches.length).toBeGreaterThan(0);
    for (const m of matches) {
      expect(m.fullDescription).toBeUndefined();
      expect(m.ideatorId).toBeUndefined();
    }

    const unlock = await app.inject({
      method: 'POST',
      url: '/api/buyer/unlock',
      headers: { 'x-api-key': buyerKey },
      payload: {
        buyerId,
        ideaId: createdIdeaId,
        exclusiveLock: true,
        desiredAsset: 'raw_idea',
      },
    });
    expect(unlock.statusCode).toBe(200);
    const projectId = unlock.json().project.id;

    // Test clean off-chain SettlementProvider fallback
    const offchainSettle = await app.inject({
      method: 'POST',
      url: `/api/buyer/projects/${projectId}/settle`,
      headers: { 'x-api-key': buyerKey },
      payload: { forceOffchain: true },
    });
    expect(offchainSettle.statusCode).toBe(200);
    expect(offchainSettle.json().rail).toBe('offchain_credits');
    expect(offchainSettle.json().provenance.licenseType).toBe('EXCLUSIVE_VAULT_LOCK');

    // Verify Jury revision ticket generation when quorum fails
    const revUnlock = await app.inject({
      method: 'POST',
      url: '/api/buyer/unlock',
      headers: { 'x-api-key': buyerKey },
      payload: {
        buyerId,
        ideaId: createdIdeaId,
        exclusiveLock: true,
        desiredAsset: 'polished_product',
        budgetUsd: 1800,
      },
    });
    const revProjId = revUnlock.json().project.id;
    const revComm = await app.inject({
      method: 'POST',
      url: `/api/buyer/projects/${revProjId}/commission`,
      headers: { 'x-api-key': buyerKey },
    });
    expect(revComm.statusCode).toBe(200);
    const buildTask =
      revComm.json().tasks.find((t: { taskKind: string; status: string }) => t.taskKind === 'build' && t.status === 'open') ??
      revComm.json().tasks.find((t: { status: string }) => t.status === 'open');
    expect(buildTask).toBeTruthy();

    const claimRevRes = await app.inject({
      method: 'POST',
      url: `/api/tasks/${buildTask.id}/claim`,
      headers: { 'x-api-key': DEMO_API_KEYS.workerDevL3 },
    });
    expect(claimRevRes.statusCode).toBe(200);

    const subRes = await app.inject({
      method: 'POST',
      url: `/api/tasks/${buildTask.id}/submit`,
      headers: { 'x-api-key': DEMO_API_KEYS.workerDevL3 },
      payload: {
        workerActorId: SEED_IDS.actors.workerDevL3,
        summary: 'Incomplete stub missing validation checks',
        deliverableArtifact: { stub: true },
        testResults: { passed: 0, failed: 2 },
        sandboxLogs: ['[sandbox] validation assertion failed'],
      },
    });
    expect(subRes.statusCode).toBe(200);
    const subId = subRes.json().submission.id;

    const juryKeys = [
      { id: SEED_IDS.actors.juryL1Alice, key: DEMO_API_KEYS.juryL1Alice },
      { id: SEED_IDS.actors.juryL1Bob, key: 'bf_demo_jury_bob_key_010' },
      { id: SEED_IDS.actors.juryL1Agent, key: 'bf_demo_jury_agent_key_011' },
    ];
    let lastVoteBody: Record<string, unknown> = {};
    for (const j of juryKeys) {
      const vRes = await app.inject({
        method: 'POST',
        url: '/api/jury/vote',
        headers: { 'x-api-key': j.key },
        payload: {
          submissionId: subId,
          jurorActorId: j.id,
          score: 42,
          passed: false,
          structuredComments: {
            strengths: ['Minimal scaffold compiles'],
            defects: ['Missing input schema validation and unit test coverage'],
            requestedChanges: ['Add Zod validation and pass all unit test cases'],
            confidence: 0.9,
          },
        },
      });
      expect(vRes.statusCode).toBe(200);
      lastVoteBody = vRes.json();
    }
    expect(lastVoteBody.quorumReached).toBe(true);
    expect((lastVoteBody.consensus as { passed: boolean }).passed).toBe(false);
    expect((lastVoteBody.task as { status: string }).status).toBe('revision_requested');
    expect((lastVoteBody.task as { revisionInstructions: string | null }).revisionInstructions).toBeTruthy();

    // Benchmark 3-way compare
    const benchRes = await app.inject({
      method: 'POST',
      url: '/api/benchmark/compare',
      payload: { budgetUsd: 2500, domain: 'fintech', productTier: 'mvp' },
    });
    expect(benchRes.statusCode).toBe(200);
    const bench = benchRes.json();
    expect(bench.brokerforge.platform).toBe('brokerforge');
    expect(bench.upwork.platform).toBe('upwork');
    expect(bench.cursorSolo.platform).toBe('cursor_solo');
  }, 90_000);

  it('runs the full live E2E agent simulation over API + DB + AI Broker + EVM (JSON)', async () => {
    const simRes = await app.inject({
      method: 'POST',
      url: '/api/simulator/run',
      payload: { domain: 'devtools', budgetUsd: 1650 },
    });
    expect(simRes.statusCode).toBe(200);
    const body = simRes.json();
    expect(body.summary.passed).toBe(true);
    expect(body.summary.rail).toBe('evm_usdc_escrow');
    expect(body.summary.onChainTokenId).toBeTruthy();
    expect(body.summary.lockTxHash.startsWith('0x')).toBe(true);
    expect(body.summary.releaseTxHash.startsWith('0x')).toBe(true);
    expect(body.summary.mintTxHash.startsWith('0x')).toBe(true);
    expect(body.events.length).toBeGreaterThanOrEqual(14);
    expect(body.artifacts.provenance.licenseType).toBe('WORK_FOR_HIRE_COMMERCIAL');
  }, 90_000);

  it('streams live E2E agent simulation steps via SSE (?stream=true)', async () => {
    const sseRes = await app.inject({
      method: 'POST',
      url: '/api/simulator/run?stream=true',
      payload: { domain: 'fintech', budgetUsd: 1500 },
    });
    expect(sseRes.statusCode).toBe(200);
    expect(sseRes.headers['content-type']).toContain('text/event-stream');
    expect(sseRes.body).toContain('event: step');
    expect(sseRes.body).toContain('event: complete');
  }, 90_000);
});

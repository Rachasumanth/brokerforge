import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import {
  closePool,
  computeTextEmbedding128,
  DEMO_API_KEYS,
  query,
  runMigrations,
  SEED_IDS,
  seedDatabase,
} from '@brokerforge/db';
import { buildServer } from './server.js';
import { resetLlmRouterCache } from './services/aiBroker.js';

describe('@brokerforge/api integration & E2E', () => {
  let app: FastifyInstance;
  const createdActorHandles: string[] = [];
  const createdOssTicketIds: string[] = [];
  const createdProjectIds: string[] = [];
  const originalFetch = globalThis.fetch.bind(globalThis);
  let prevOpenRouterKey: string | undefined;
  let failAllOpenRouterCalls = false;
  let openRouterCallCount = 0;

  function makeJsonResponse(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  }

  function extractJsonPayloadFromMessages(messages: Array<{ role: string; content: string }>): Record<string, unknown> {
    const userMsg = [...messages].reverse().find((m) => m.role === 'user')?.content ?? '{}';
    try {
      return JSON.parse(userMsg) as Record<string, unknown>;
    } catch {
      return {};
    }
  }

  function installFetchMock(): void {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

      // Never hit external GitHub network in deterministic tests
      if (url.startsWith('https://api.github.com/')) {
        return makeJsonResponse({ message: 'Not Found' }, 404);
      }

      if (url.startsWith('https://openrouter.ai/api/v1/embeddings')) {
        openRouterCallCount++;
        if (failAllOpenRouterCalls) {
          return makeJsonResponse({ error: { message: 'Simulated OpenRouter outage' } }, 503);
        }
        const parsed = JSON.parse(String(init?.body ?? '{}')) as { input?: string | string[] };
        const inputs = Array.isArray(parsed.input)
          ? parsed.input
          : [typeof parsed.input === 'string' ? parsed.input : ''];
        return makeJsonResponse({
          data: inputs.map((text, index) => ({
            index,
            embedding: computeTextEmbedding128(text),
          })),
        });
      }

      if (url.startsWith('https://openrouter.ai/api/v1/chat/completions')) {
        openRouterCallCount++;
        if (failAllOpenRouterCalls) {
          return makeJsonResponse({ error: { message: 'Simulated OpenRouter outage' } }, 503);
        }

        const parsed = JSON.parse(String(init?.body ?? '{}')) as {
          messages?: Array<{ role: string; content: string }>;
        };
        const messages = parsed.messages ?? [];
        const sysFirst = messages[0]?.content ?? '';
        const schemaMatch = sysFirst.match(/matching schema "([^"]+)"/);
        const schemaName = schemaMatch?.[1] ?? 'PlainText';
        const userPayload = extractJsonPayloadFromMessages(messages);

        let contentText = 'BrokerForge verifies clean-room execution via isolated Node sandboxes, L1 Jury consensus, and EVM escrow.';

        if (schemaName === 'IdeaAudit') {
          const maxSim = Number(userPayload.computedMaxVaultSimilarity ?? 0);
          const subIdea = (userPayload.submittedIdea ?? {}) as { title?: string; domain?: string };
          const isDup = maxSim >= 0.72;
          contentText = JSON.stringify({
            noveltyScore: isDup ? 25 : 91,
            feasibilityScore: isDup ? 60 : 88,
            semanticUniquenessScore: isDup ? 22 : 95,
            isGenericCloneOrSpam: isDup,
            rawIdeaValuationUsd: isDup ? 0 : 620,
            suggestedBuildBudgetUsd: isDup ? 0 : 1850,
            redactedSummary: `Clean-room ${subIdea.domain ?? 'saas'} architecture for ${subIdea.title ?? 'enterprise workflow'} with deterministic verification.`,
            auditRationale: isDup
              ? 'Rejected as semantic duplicate against an existing vetted vault idea.'
              : 'Strong domain specificity, feasible microservice boundary, and high semantic uniqueness.',
          });
        } else if (schemaName === 'BuyerDiscovery') {
          const candidates = (userPayload.redactedCandidates ?? []) as Array<{ ideaId: string; fitScore?: number }>;
          const req = (userPayload.buyerRequirements ?? {}) as { desiredAsset?: string; budgetUsd?: number };
          contentText = JSON.stringify({
            discoverySummary: `Matched ${candidates.length} vetted blind-vault idea(s) aligned with your domain and budget requirements.`,
            recommendedAsset: req.desiredAsset === 'raw_idea' || Number(req.budgetUsd ?? 1000) < 600 ? 'raw_idea' : 'polished_product',
            fitAdjustments: candidates.map((c, idx) => ({
              ideaId: c.ideaId,
              fitScore: Math.max(70, Math.min(98, Math.round(c.fitScore ?? 90 - idx * 4))),
            })),
          });
        } else if (schemaName === 'TaskDecomposition') {
          contentText = JSON.stringify({
            packets: [
              {
                taskKind: 'build',
                title: 'Implement Clean-Room Core Tariff Engine',
                objective: 'Implement deterministic TypeScript module satisfying input/output contract.',
                inputContract: { hsCode: 'string', declaredValueUsd: 'number' },
                outputContract: { tariffUsd: 'number', bufferUsdc: 'number' },
                acceptanceCriteria: ['Strict TypeScript types', 'Passes isolated Vitest assertions'],
                sanitizedContext: 'Standalone clean-room TypeScript module.',
                requiredLevel: 'L3',
                budgetShareWeight: 48,
              },
              {
                taskKind: 'qa',
                title: 'Adversarial Contract QA Suite',
                objective: 'Verify boundary cases and invalid payload rejection.',
                inputContract: { module: 'TariffEngine' },
                outputContract: { passed: 'number', failed: 'number' },
                acceptanceCriteria: ['Validates boundary values and errors'],
                sanitizedContext: 'Clean-room QA packet.',
                requiredLevel: 'L2',
                budgetShareWeight: 22,
              },
              {
                taskKind: 'analytics',
                title: 'Telemetry Schema & SLO Queries',
                objective: 'Author zero-PII event schema and read-only SQL KPIs.',
                inputContract: { events: ['tariff.quoted'] },
                outputContract: { eventSchema: 'array', sqlKpis: 'array', alertThresholds: 'object' },
                acceptanceCriteria: ['Zero PII fields', 'Read-only SQL KPIs'],
                sanitizedContext: 'Internal AI Employee telemetry packet.',
                requiredLevel: 'L2',
                budgetShareWeight: 12,
              },
              {
                taskKind: 'marketing',
                title: 'Technical GTM Copy & Quickstart',
                objective: 'Write crisp developer landing copy and curl quickstart.',
                inputContract: { domain: 'fintech' },
                outputContract: { landingCopyMarkdown: 'string', quickstartCurl: 'array' },
                acceptanceCriteria: ['No placeholder copy', 'Valid curl quickstart'],
                sanitizedContext: 'Clean-room GTM packet.',
                requiredLevel: 'L2',
                budgetShareWeight: 18,
              },
            ],
            routingNotes: 'Routed core build to L3 worker and compact telemetry to internal AI Employee.',
          });
        } else if (schemaName === 'AiEmployeeDeliverable') {
          const kind = String(userPayload.taskKind ?? 'analytics');
          if (kind === 'marketing') {
            contentText = JSON.stringify({
              summary: 'Generated technical GTM positioning and curl quickstart for clean-room API.',
              deliverableArtifact: {
                landingCopyMarkdown:
                  '# Verified Clean-Room API\n\nDeterministic execution with isolated sandbox tests, zero PII leaks, and cryptographic provenance.',
                quickstartCurl: [
                  'curl -X POST https://api.example.com/v1/execute -H "content-type: application/json" -d \'{"amount":100}\'',
                ],
                launchChecklist: ['Publish quickstart docs', 'Enable sandbox verification'],
              },
              automatedChecks: ['Verified substantive markdown copy', 'Verified curl quickstart command'],
            });
          } else if (kind === 'qa') {
            contentText = JSON.stringify({
              summary: 'Generated executable Vitest QA contract suite.',
              deliverableArtifact: {
                testFiles: {
                  'src/contract.test.ts':
                    "import { describe, expect, it } from 'vitest'; describe('contract', () => { it('passes', () => { expect(1 + 1).toBe(2); }); });",
                },
                testVectors: [{ id: 'QA-1', criterion: 'Boundary validation', status: 'passed' }],
              },
              automatedChecks: ['Compiled & ran QA Vitest suite'],
            });
          } else if (kind === 'build') {
            contentText = JSON.stringify({
              summary: 'Generated clean-room TypeScript implementation and unit tests.',
              deliverableArtifact: {
                files: {
                  'src/index.ts':
                    'export function computeQuote(amount: number): { ok: boolean; amount: number } { if (!Number.isFinite(amount) || amount < 0) throw new Error("Invalid amount"); return { ok: true, amount }; }',
                  'src/index.test.ts':
                    "import { describe, expect, it } from 'vitest'; import { computeQuote } from './index'; describe('computeQuote', () => { it('returns valid quote', () => { expect(computeQuote(100).ok).toBe(true); }); });",
                },
              },
              automatedChecks: ['Compiled TypeScript module', 'Passed unit tests'],
            });
          } else {
            contentText = JSON.stringify({
              summary: 'Authored zero-PII telemetry event schema, SELECT KPIs, and numeric SLO thresholds.',
              deliverableArtifact: {
                eventSchema: [
                  {
                    eventName: 'workflow.executed',
                    properties: { durationMs: 'number', status: 'string' },
                    piiAllowed: false,
                  },
                ],
                sqlKpis: [
                  "SELECT DATE_TRUNC('hour', ts) AS hour, COUNT(*) AS total FROM telemetry_events GROUP BY 1;",
                ],
                alertThresholds: { p95LatencyMsMax: 400, errorRateMaxPct: 1.5 },
              },
              automatedChecks: ['Validated zero-PII schema', 'Validated read-only SELECT KPI query'],
            });
          }
        } else if (schemaName === 'JurySynthesis') {
          contentText = JSON.stringify({
            synthesizedRevisionTicket:
              'Jury Revision Required: Replace empty stub with working TypeScript module and passing Vitest assertions.',
            cleanRoomRevisionPrompt:
              'Implement full Zod/input validation and include unit test files passing in isolated Node sandbox.',
            actionItems: ['Replace stub with TypeScript implementation', 'Pass isolated sandbox tests'],
          });
        } else if (schemaName === 'OssMaintainerReview') {
          const sub = (userPayload.submission ?? {}) as {
            patchContent?: string | null;
            files?: Record<string, string> | null;
            summary?: string | null;
          };
          const patch = String(sub.patchContent ?? '');
          const hasFiles = Boolean(sub.files && Object.keys(sub.files).length > 0);
          const shouldReject = patch.includes('REJECT_ME') || (!hasFiles && patch.length < 30);
          contentText = JSON.stringify(
            shouldReject
              ? {
                  approved: false,
                  score: 35,
                  aiReviewNotes:
                    'Rejected: submission does not satisfy the acceptance criteria or lacks complete passing test coverage.',
                  checkedCriteria: [],
                  missingCriteria: ['Passes vitest'],
                }
              : {
                  approved: true,
                  score: 94,
                  aiReviewNotes:
                    'Approved: timeout guard implementation and unit tests pass isolated sandbox verification and satisfy all acceptance criteria.',
                  checkedCriteria: ['Passes vitest'],
                  missingCriteria: [],
                }
          );
        } else if (schemaName === 'BrokerChatIntent') {
          const userMsg = [...messages].reverse().find((m) => m.role === 'user')?.content.toLowerCase() ?? '';
          const intent = userMsg.includes('compare') || userMsg.includes('upwork')
            ? 'compare_benchmark'
            : userMsg.includes('find') || userMsg.includes('discover')
              ? 'discover_ideas'
              : userMsg.includes('task') || userMsg.includes('queue')
                ? 'worker_queue'
                : 'general_qa';
          contentText = JSON.stringify({
            intent,
            domain: 'fintech',
            budgetUsd: 2500,
            productTier: 'mvp',
            desiredAsset: 'polished_product',
            goal: userMsg,
            replyText: `Processed ${intent} via live AI Broker router.`,
          });
        } else if (schemaName === 'BenchmarkComparisonRefinement') {
          contentText = JSON.stringify({
            recommendationSummary:
              'BrokerForge executes inside your exact $2,500 cap with isolated sandbox verification, L1 Jury QA, and EVM provenance, whereas Upwork adds freelancer coordination overhead and Cursor solo demands dozens of DIY hours.',
            brokerforgeTradeoffNote: 'L1 multi-juror consensus adds review turnaround before escrow release.',
          });
        }

        return makeJsonResponse({
          id: 'mock-openrouter-chat',
          model: 'openrouter/free',
          choices: [{ message: { role: 'assistant', content: contentText } }],
          usage: { prompt_tokens: 100, completion_tokens: 80, total_tokens: 180 },
        });
      }

      // Pass through local Hardhat EVM RPC (127.0.0.1:8545) and any non-LLM traffic
      return originalFetch(input, init);
    }) as typeof fetch;
  }

  beforeAll(async () => {
    prevOpenRouterKey = process.env.OPENROUTER_API_KEYS;
    if (!prevOpenRouterKey || !prevOpenRouterKey.trim()) {
      process.env.OPENROUTER_API_KEYS = 'sk-or-test-mock-key-0000000000';
    }
    resetLlmRouterCache();
    installFetchMock();
    await runMigrations();
    await seedDatabase();
    app = await buildServer();
    await app.ready();
  });

  afterAll(async () => {
    globalThis.fetch = originalFetch;
    if (prevOpenRouterKey === undefined) {
      delete process.env.OPENROUTER_API_KEYS;
    } else {
      process.env.OPENROUTER_API_KEYS = prevOpenRouterKey;
    }
    resetLlmRouterCache();

    if (createdOssTicketIds.length > 0) {
      await query('DELETE FROM oss_tickets WHERE id = ANY($1::uuid[])', [createdOssTicketIds]);
    }
    if (createdProjectIds.length > 0) {
      const taskRows = await query<{ id: string }>(
        'SELECT id::text AS id FROM fungible_tasks WHERE project_id = ANY($1::uuid[])',
        [createdProjectIds]
      );
      const taskIds = taskRows.rows.map((r) => r.id);
      if (taskIds.length > 0) {
        await query('DELETE FROM credits_ledger WHERE reference_id = ANY($1::text[])', [taskIds]);
      }
      await query(
        `DELETE FROM credits_ledger WHERE reference_id = ANY($1::text[])`,
        [createdProjectIds]
      );
      await query('DELETE FROM provenance_certificates WHERE project_id = ANY($1::uuid[])', [
        createdProjectIds,
      ]);
      await query('DELETE FROM projects WHERE id = ANY($1::uuid[])', [createdProjectIds]);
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

  it('exposes /health with Postgres, LLM, and EVM status plus /openapi.json and removes /api/simulator/run', async () => {
    const healthRes = await app.inject({ method: 'GET', url: '/health' });
    expect(healthRes.statusCode).toBe(200);
    const health = healthRes.json();
    expect(health.ok).toBe(true);
    expect(health.postgres.ok).toBe(true);
    expect(typeof health.llm.fallbackAvailable).toBe('boolean');
    expect(Array.isArray(health.llm.providers)).toBe(true);
    expect(health.evm.enabled).toBe(true);
    expect(health.evm.connected).toBe(true);
    expect(health.evm.chainId).toBe(31337);

    const specRes = await app.inject({ method: 'GET', url: '/openapi.json' });
    expect(specRes.statusCode).toBe(200);
    expect(specRes.json().openapi).toBe('3.0.3');

    const docsRes = await app.inject({ method: 'GET', url: '/docs' });
    expect(docsRes.statusCode).toBe(200);

    // Deleted simulator endpoints must return 404
    const simRemovedRes = await app.inject({
      method: 'POST',
      url: '/api/simulator/run',
      payload: { domain: 'devtools', budgetUsd: 1500 },
    });
    expect(simRemovedRes.statusCode).toBe(404);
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

    const meKey = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { 'x-api-key': regBody.apiKey },
    });
    expect(meKey.statusCode).toBe(200);
    expect(meKey.json().authMethod).toBe('api_key');

    const meJwt = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { authorization: `Bearer ${regBody.token}` },
    });
    expect(meJwt.statusCode).toBe(200);
    expect(meJwt.json().authMethod).toBe('jwt');

    const meHeader = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { 'x-actor-id': regBody.actor.id },
    });
    expect(meHeader.statusCode).toBe(200);
    expect(meHeader.json().authMethod).toBe('actor_header');

    const unauth = await app.inject({ method: 'GET', url: '/api/auth/me' });
    expect(unauth.statusCode).toBe(401);
    const badKey = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { 'x-api-key': 'bf_invalid_000' },
    });
    expect(badKey.statusCode).toBe(401);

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

    const mineB = await app.inject({
      method: 'GET',
      url: '/api/ideas/mine',
      headers: { 'x-api-key': keyB },
    });
    expect(mineB.statusCode).toBe(200);
    expect(mineB.json().ideas.length).toBe(0);
  }, 45_000);

  it('enforces L1 vs L2+ gating and real OSS Maintainer Review (rejects unverified fake URL & failed review, promotes on verified code)', async () => {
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

    const l1Avail = await app.inject({
      method: 'GET',
      url: '/api/tasks/available',
      headers: { 'x-api-key': l1Key },
    });
    expect(l1Avail.statusCode).toBe(200);
    expect(l1Avail.json().unlockedPaidTasks).toBe(false);
    expect(l1Avail.json().tasks.length).toBe(0);

    const claimDenied = await app.inject({
      method: 'POST',
      url: `/api/tasks/${SEED_IDS.tasks.qaReplaySuite}/claim`,
      headers: { 'x-api-key': l1Key },
    });
    expect(claimDenied.statusCode).toBe(403);
    expect(claimDenied.json().code).toBe('INSUFFICIENT_TRUST_LEVEL');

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

    // 1. Unreachable/fake PR URL with NO patchContent or files must return 422!
    const fakeUrlSubmit = await app.inject({
      method: 'POST',
      url: `/api/oss/tickets/${tempTicketId}/submit`,
      headers: { 'x-api-key': l1Key },
      payload: {
        prUrl: 'https://github.com/brokerforge/sdk-ts/pull/999',
        summary: 'Implemented timeout guard without attaching any diff or files',
      },
    });
    expect(fakeUrlSubmit.statusCode).toBe(422);
    expect(fakeUrlSubmit.json().code).toBe('UNVERIFIED_OSS_SUBMISSION');

    // 2. Rejected review (failing files or maintainer rejection) keeps ticket claimed without awarding XP!
    const rejectedSubmit = await app.inject({
      method: 'POST',
      url: `/api/oss/tickets/${tempTicketId}/submit`,
      headers: { 'x-api-key': l1Key },
      payload: {
        patchContent: '--- a/src/guard.ts\n+++ b/src/guard.ts\n+// REJECT_ME incomplete stub',
        files: {
          'src/guard.test.ts':
            "import { it, expect } from 'vitest'; it('fails', () => { expect(1).toBe(2); });",
        },
        summary: 'Incomplete timeout guard failing unit tests',
      },
    });
    expect(rejectedSubmit.statusCode).toBe(200);
    expect(rejectedSubmit.json().approved).toBe(false);
    expect(rejectedSubmit.json().xpAwarded).toBe(0);
    expect(rejectedSubmit.json().leveledUp).toBe(false);
    expect(rejectedSubmit.json().ticket.status).toBe('claimed');
    expect(rejectedSubmit.json().currentLevel).toBe('L1');

    // 3. Valid TypeScript patch & files passing isolated NodeSandboxProvider + AI Maintainer merges & promotes L1 -> L2!
    const validSubmit = await app.inject({
      method: 'POST',
      url: `/api/oss/tickets/${tempTicketId}/submit`,
      headers: { 'x-api-key': l1Key },
      payload: {
        patchContent: [
          '--- a/src/guard.ts',
          '+++ b/src/guard.ts',
          '+export function withTimeoutGuard<T>(fn: () => T, ms: number): T {',
          '+  if (ms <= 0) throw new Error("Timeout must be positive");',
          '+  return fn();',
          '+}',
        ].join('\n'),
        files: {
          'src/guard.ts':
            'export function withTimeoutGuard<T>(fn: () => T, ms: number): T { if (ms <= 0) throw new Error("Timeout must be positive"); return fn(); }',
          'src/guard.test.ts':
            "import { describe, expect, it } from 'vitest'; import { withTimeoutGuard } from './guard'; describe('withTimeoutGuard', () => { it('executes valid timeout', () => { expect(withTimeoutGuard(() => 42, 500)).toBe(42); }); });",
        },
        summary: 'Implemented deterministic timeout guard with passing unit tests',
      },
    });
    expect(validSubmit.statusCode).toBe(200);
    expect(validSubmit.json().approved).toBe(true);
    expect(validSubmit.json().leveledUp).toBe(true);
    expect(validSubmit.json().currentLevel).toBe('L2');
    expect(validSubmit.json().xpAwarded).toBe(110);
    expect(validSubmit.json().ticket.status).toBe('merged');
    expect(validSubmit.json().sandbox.passed).toBe(true);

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
  }, 45_000);

  it('enforces USDC-backed credits topup via Hardhat faucet, real sandbox verification, Jury gating, and real EVM settlement', async () => {
    const nonce = crypto.randomBytes(3).toString('hex');
    const buyerHandle = `test_evm_buyer_${nonce}`;
    const ideatorHandle = `test_evm_ideator_${nonce}`;
    createdActorHandles.push(buyerHandle, ideatorHandle);

    const ideatorReg = await app.inject({
      method: 'POST',
      url: '/api/actors/register',
      payload: { handle: ideatorHandle, displayName: 'EVM Ideator', actorKind: 'human', roles: ['ideator'] },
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

    const buyerReg = await app.inject({
      method: 'POST',
      url: '/api/actors/register',
      payload: { handle: buyerHandle, displayName: 'EVM Buyer', actorKind: 'human', roles: ['buyer'] },
    });
    const buyerKey = buyerReg.json().apiKey;
    const buyerId = buyerReg.json().actor.id;

    // 1. Topup without USDC balance must fail with 402 INSUFFICIENT_USDC_BALANCE
    const underfundedTopup = await app.inject({
      method: 'POST',
      url: '/api/buyer/credits/topup',
      headers: { 'x-api-key': buyerKey },
      payload: { actorId: buyerId, usdcAmount: 30, planName: 'starter_pack' },
    });
    expect(underfundedTopup.statusCode).toBe(402);
    expect(underfundedTopup.json().code).toBe('INSUFFICIENT_USDC_BALANCE');

    // 2. Claim Hardhat chainId 31337 MockUSDC faucet -> records real txHash + USDC balance
    const faucetRes = await app.inject({
      method: 'POST',
      url: '/api/buyer/usdc/faucet',
      headers: { 'x-api-key': buyerKey },
      payload: { actorId: buyerId, amountUsdc: 5000 },
    });
    expect(faucetRes.statusCode).toBe(200);
    expect(faucetRes.json().txHash.startsWith('0x')).toBe(true);
    expect(faucetRes.json().balanceUsdc).toBe(5000);

    // 3. Topup debits USDC (30 USDC -> 300 CREDITS) atomically
    const topupRes = await app.inject({
      method: 'POST',
      url: '/api/buyer/credits/topup',
      headers: { 'x-api-key': buyerKey },
      payload: { actorId: buyerId, usdcAmount: 30, planName: 'starter_pack' },
    });
    expect(topupRes.statusCode).toBe(200);
    expect(topupRes.json().balanceCredits).toBe(300);
    expect(topupRes.json().balanceUsdc).toBe(4970);
    expect(topupRes.json().usdcDebitEntry.deltaAmount).toBe(-30);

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

    // 4. Raw idea unlock + forceOffchain rejection + real EVM settlement
    const unlockRaw = await app.inject({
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
    expect(unlockRaw.statusCode).toBe(200);
    const rawProjectId = unlockRaw.json().project.id;
    createdProjectIds.push(rawProjectId);

    const forceOffchainDenied = await app.inject({
      method: 'POST',
      url: `/api/buyer/projects/${rawProjectId}/settle`,
      headers: { 'x-api-key': buyerKey },
      payload: { forceOffchain: true },
    });
    expect(forceOffchainDenied.statusCode).toBe(400);
    expect(forceOffchainDenied.json().code).toBe('FORCE_OFFCHAIN_FORBIDDEN');

    const rawSettle = await app.inject({
      method: 'POST',
      url: `/api/buyer/projects/${rawProjectId}/settle`,
      headers: { 'x-api-key': buyerKey },
      payload: {},
    });
    expect(rawSettle.statusCode).toBe(200);
    expect(rawSettle.json().rail).toBe('evm_usdc_escrow');
    expect(rawSettle.json().lockTxHash.startsWith('0x')).toBe(true);
    expect(rawSettle.json().releaseTxHash.startsWith('0x')).toBe(true);
    expect(rawSettle.json().mintTxHash.startsWith('0x')).toBe(true);
    expect(rawSettle.json().onChainTokenId).toBeTruthy();
    expect(rawSettle.json().provenance.licenseType).toBe('EXCLUSIVE_VAULT_LOCK');

    // 5. Commission polished_product -> locks on-chain escrow upfront, runs AI employee in real sandbox, blocks unapproved settle!
    const prodUnlock = await app.inject({
      method: 'POST',
      url: '/api/buyer/unlock',
      headers: { 'x-api-key': buyerKey },
      payload: {
        buyerId,
        ideaId: createdIdeaId,
        exclusiveLock: true,
        desiredAsset: 'polished_product',
        budgetUsd: 1600,
      },
    });
    expect(prodUnlock.statusCode).toBe(200);
    const prodProjId = prodUnlock.json().project.id;
    createdProjectIds.push(prodProjId);

    const commRes = await app.inject({
      method: 'POST',
      url: `/api/buyer/projects/${prodProjId}/commission`,
      headers: { 'x-api-key': buyerKey },
    });
    expect(commRes.statusCode).toBe(200);
    const commBody = commRes.json();
    expect(commBody.project.settlementRail).toBe('evm_usdc_escrow');
    expect(commBody.project.escrowTxHash.startsWith('0x')).toBe(true);

    // Cannot settle polished_product before Jury approves all tasks!
    const prematureSettle = await app.inject({
      method: 'POST',
      url: `/api/buyer/projects/${prodProjId}/settle`,
      headers: { 'x-api-key': buyerKey },
      payload: {},
    });
    expect(prematureSettle.statusCode).toBe(409);
    expect(prematureSettle.json().code).toBe('PROJECT_NOT_READY_FOR_SETTLEMENT');

    const juryKeys = [
      { id: SEED_IDS.actors.juryL1Alice, key: DEMO_API_KEYS.juryL1Alice },
      { id: SEED_IDS.actors.juryL1Bob, key: 'bf_demo_jury_bob_key_010' },
      { id: SEED_IDS.actors.juryL1Agent, key: 'bf_demo_jury_agent_key_011' },
    ];

    const tasksList = commBody.tasks as Array<{
      id: string;
      taskKind: string;
      executionMode: string;
      status: string;
    }>;
    const buildTask = tasksList.find((t) => t.taskKind === 'build' && t.status === 'open')!;
    expect(buildTask).toBeTruthy();

    // Claim build task and test verify-sandbox + submit security leak + submit spoofed stub + jury rejection + valid resubmission
    const claimBuild = await app.inject({
      method: 'POST',
      url: `/api/tasks/${buildTask.id}/claim`,
      headers: { 'x-api-key': DEMO_API_KEYS.workerDevL3 },
    });
    expect(claimBuild.statusCode).toBe(200);

    const previewPass = await app.inject({
      method: 'POST',
      url: `/api/tasks/${buildTask.id}/verify-sandbox`,
      headers: { 'x-api-key': DEMO_API_KEYS.workerDevL3 },
      payload: {
        deliverableArtifact: {
          files: {
            'src/tariff.ts':
              'export function hedgeTariff(valueUsd: number, rateBps: number): number { return Number(((valueUsd * rateBps) / 10000).toFixed(2)); }',
            'src/tariff.test.ts':
              "import { describe, expect, it } from 'vitest'; import { hedgeTariff } from './tariff'; describe('hedgeTariff', () => { it('computes buffer', () => { expect(hedgeTariff(1000, 450)).toBe(45); }); });",
          },
        },
      },
    });
    expect(previewPass.statusCode).toBe(200);
    expect(previewPass.json().passed).toBe(true);
    expect(previewPass.json().exitCode).toBe(0);
    expect(previewPass.json().testResults.passed).toBe(1);
    expect(previewPass.json().testResults.failed).toBe(0);

    const previewFail = await app.inject({
      method: 'POST',
      url: `/api/tasks/${buildTask.id}/verify-sandbox`,
      headers: { 'x-api-key': DEMO_API_KEYS.workerDevL3 },
      payload: { deliverableArtifact: { stub: true } },
    });
    expect(previewFail.statusCode).toBe(200);
    expect(previewFail.json().passed).toBe(false);
    expect(previewFail.json().testResults.failed).toBeGreaterThan(0);

    // Reject clean-room leak / dangerous capability with HTTP 422 SANDBOX_SECURITY_VIOLATION
    const leakSubmit = await app.inject({
      method: 'POST',
      url: `/api/tasks/${buildTask.id}/submit`,
      headers: { 'x-api-key': DEMO_API_KEYS.workerDevL3 },
      payload: {
        workerActorId: SEED_IDS.actors.workerDevL3,
        summary: 'Submission leaking env secret',
        deliverableArtifact: {
          files: {
            'src/leak.ts': 'export const leaked = process.env.SECRET_KEY;',
          },
        },
      },
    });
    expect(leakSubmit.statusCode).toBe(422);
    expect(leakSubmit.json().code).toBe('SANDBOX_SECURITY_VIOLATION');

    // Submit { stub: true } with SPOOFED green testResults/logs -> server ignores spoofed values and stores truthful failure!
    const spoofedStubSubmit = await app.inject({
      method: 'POST',
      url: `/api/tasks/${buildTask.id}/submit`,
      headers: { 'x-api-key': DEMO_API_KEYS.workerDevL3 },
      payload: {
        workerActorId: SEED_IDS.actors.workerDevL3,
        summary: 'Incomplete stub trying to spoof sandbox logs',
        deliverableArtifact: { stub: true },
        testResults: { passed: 99, failed: 0 },
        sandboxLogs: ['[spoofed] all tests passed'],
      },
    });
    expect(spoofedStubSubmit.statusCode).toBe(200);
    expect(spoofedStubSubmit.json().sandbox.passed).toBe(false);
    expect(spoofedStubSubmit.json().submission.testResults.passed).toBe(0);
    expect(spoofedStubSubmit.json().submission.testResults.failed).toBeGreaterThan(0);
    expect(spoofedStubSubmit.json().submission.sandboxLogs.join('\n')).not.toContain('[spoofed]');

    // 3 jurors reject the stub -> triggers Jury revision ticket
    const stubSubId = spoofedStubSubmit.json().submission.id;
    let lastRejectBody: Record<string, unknown> = {};
    for (const j of juryKeys) {
      const vRes = await app.inject({
        method: 'POST',
        url: '/api/jury/vote',
        headers: { 'x-api-key': j.key },
        payload: {
          submissionId: stubSubId,
          jurorActorId: j.id,
          score: 38,
          passed: false,
          structuredComments: {
            strengths: ['Acknowledges contract shape'],
            defects: ['Stub deliverable failed sandbox verification'],
            requestedChanges: ['Implement real TypeScript module and pass Vitest suite'],
            confidence: 0.92,
          },
        },
      });
      expect(vRes.statusCode).toBe(200);
      lastRejectBody = vRes.json();
    }
    expect(lastRejectBody.quorumReached).toBe(true);
    expect((lastRejectBody.consensus as { passed: boolean }).passed).toBe(false);
    expect((lastRejectBody.task as { status: string }).status).toBe('revision_requested');

    // Re-submit valid deliverable for buildTask and complete remaining open human_or_agent tasks
    const validResubmit = await app.inject({
      method: 'POST',
      url: `/api/tasks/${buildTask.id}/submit`,
      headers: { 'x-api-key': DEMO_API_KEYS.workerDevL3 },
      payload: {
        workerActorId: SEED_IDS.actors.workerDevL3,
        summary: 'Implemented clean-room tariff hedger with full passing unit tests',
        deliverableArtifact: {
          files: {
            'src/tariff.ts':
              'export function hedgeTariff(valueUsd: number, rateBps: number): number { return Number(((valueUsd * rateBps) / 10000).toFixed(2)); }',
            'src/tariff.test.ts':
              "import { describe, expect, it } from 'vitest'; import { hedgeTariff } from './tariff'; describe('hedgeTariff', () => { it('computes buffer', () => { expect(hedgeTariff(1000, 450)).toBe(45); }); });",
          },
        },
      },
    });
    expect(validResubmit.statusCode).toBe(200);
    expect(validResubmit.json().sandbox.passed).toBe(true);

    for (const t of tasksList) {
      if (t.id === buildTask.id || t.executionMode === 'internal_ai_employee') continue;
      const workerKey =
        t.taskKind === 'qa'
          ? DEMO_API_KEYS.workerQaAgentL2
          : t.taskKind === 'marketing'
            ? 'bf_demo_worker_marketer_008'
            : DEMO_API_KEYS.workerDevL3;
      const workerId =
        t.taskKind === 'qa'
          ? SEED_IDS.actors.workerQaAgentL2
          : t.taskKind === 'marketing'
            ? SEED_IDS.actors.workerMarketerL2
            : SEED_IDS.actors.workerDevL3;

      const cRes = await app.inject({
        method: 'POST',
        url: `/api/tasks/${t.id}/claim`,
        headers: { 'x-api-key': workerKey },
      });
      expect(cRes.statusCode).toBe(200);

      const artifact =
        t.taskKind === 'qa'
          ? {
              testFiles: {
                'src/qa.test.ts':
                  "import { describe, expect, it } from 'vitest'; describe('qa', () => { it('verifies edge cases', () => { expect(2 + 2).toBe(4); }); });",
              },
              testVectors: [{ id: 'QA-1', criterion: 'Validates boundaries', status: 'passed' }],
            }
          : t.taskKind === 'marketing'
            ? {
                landingCopyMarkdown:
                  '# Tariff Differential Hedger\n\nEliminate surprise HS-code margin erosion with automated clean-room escrow buffers and CBP audit packs.',
                quickstartCurl: [
                  'curl -X POST https://api.example.com/v1/hedge -H "content-type: application/json" -d \'{"hsCode":"8471.30"}\'',
                ],
              }
            : {
                eventSchema: [
                  { eventName: 'tariff.hedged', properties: { amountUsd: 'number' }, piiAllowed: false },
                ],
                sqlKpis: ['SELECT COUNT(*) AS hedged_count FROM telemetry_events;'],
                alertThresholds: { p95LatencyMsMax: 350 },
              };

      const sRes = await app.inject({
        method: 'POST',
        url: `/api/tasks/${t.id}/submit`,
        headers: { 'x-api-key': workerKey },
        payload: {
          workerActorId: workerId,
          summary: `Completed verified ${t.taskKind} packet`,
          deliverableArtifact: artifact,
        },
      });
      expect(sRes.statusCode).toBe(200);
      expect(sRes.json().sandbox.passed).toBe(true);
    }

    // Fetch all latest submissions for the project and approve each via 3 L1 jurors
    const detailBeforeSettle = await app.inject({
      method: 'GET',
      url: `/api/buyer/projects/${prodProjId}`,
      headers: { 'x-api-key': buyerKey },
    });
    expect(detailBeforeSettle.statusCode).toBe(200);
    const submissions = detailBeforeSettle.json().submissions as Array<{
      id: string;
      status: string;
    }>;
    const pendingSubs = submissions.filter((s) => s.status === 'in_jury' || s.status === 'submitted');
    expect(pendingSubs.length).toBeGreaterThanOrEqual(4);

    for (const sub of pendingSubs) {
      for (const j of juryKeys) {
        const voteRes = await app.inject({
          method: 'POST',
          url: '/api/jury/vote',
          headers: { 'x-api-key': j.key },
          payload: {
            submissionId: sub.id,
            jurorActorId: j.id,
            score: 90,
            passed: true,
            structuredComments: {
              strengths: ['Passes isolated sandbox execution cleanly', 'Matches clean-room I/O contract'],
              defects: [],
              requestedChanges: [],
              confidence: 0.95,
            },
          },
        });
        expect(voteRes.statusCode).toBe(200);
      }
    }

    // Now all tasks are approved -> settle on real EVM!
    const prodSettle = await app.inject({
      method: 'POST',
      url: `/api/buyer/projects/${prodProjId}/settle`,
      headers: { 'x-api-key': buyerKey },
      payload: {},
    });
    expect(prodSettle.statusCode).toBe(200);
    const settledBody = prodSettle.json();
    expect(settledBody.rail).toBe('evm_usdc_escrow');
    expect(settledBody.lockTxHash.startsWith('0x')).toBe(true);
    expect(settledBody.releaseTxHash.startsWith('0x')).toBe(true);
    expect(settledBody.mintTxHash.startsWith('0x')).toBe(true);
    expect(settledBody.onChainTokenId).toBeTruthy();
    expect(settledBody.provenance.licenseType).toBe('WORK_FOR_HIRE_COMMERCIAL');

    const provRes = await app.inject({
      method: 'GET',
      url: `/api/provenance/${settledBody.provenance.id}`,
    });
    expect(provRes.statusCode).toBe(200);
    expect(provRes.json().onChainVerification.valid).toBe(true);

    // Benchmark 3-way compare + Broker chat (strictly LLM-routed, returns 503 on LLM outage)
    const benchRes = await app.inject({
      method: 'POST',
      url: '/api/benchmark/compare',
      payload: { budgetUsd: 2500, domain: 'fintech', productTier: 'mvp' },
    });
    expect(benchRes.statusCode).toBe(200);
    expect(benchRes.json().brokerforge.platform).toBe('brokerforge');

    const chatRes = await app.inject({
      method: 'POST',
      url: '/api/broker/chat',
      headers: { 'x-api-key': buyerKey },
      payload: { message: 'How does BrokerForge verify clean-room submissions?' },
    });
    expect(chatRes.statusCode).toBe(200);
    expect(chatRes.json().intent).toBe('general_qa');
    expect(chatRes.json().providerUsed).toBe('openrouter');

    failAllOpenRouterCalls = true;
    let chatFailRes;
    try {
      chatFailRes = await app.inject({
        method: 'POST',
        url: '/api/broker/chat',
        headers: { 'x-api-key': buyerKey },
        payload: { message: 'Run an end to end simulation demo' },
      });
    } finally {
      failAllOpenRouterCalls = false;
    }
    expect(chatFailRes.statusCode).toBe(503);
    expect(chatFailRes.json().code).toBe('LLM_UNAVAILABLE');
    expect(openRouterCallCount).toBeGreaterThan(0);
  }, 120_000);

  it('supports persistent broker chat threads, edit past message, file attachments, references, PDF/DOCX/MD exports, share tokens, and sector CRUD endpoints', async () => {
    const actorReg = await app.inject({
      method: 'POST',
      url: '/api/actors/register',
      payload: {
        handle: `chat_full_${Date.now()}`,
        displayName: 'Full Feature Tester',
        actorKind: 'human',
        roles: ['buyer', 'ideator', 'worker'],
        specialty: 'dev',
      },
    });
    expect(actorReg.statusCode).toBe(201);
    const { actor, apiKey } = actorReg.json();

    // 1. Send first chat turn with text file attachment and idea reference
    const firstTurn = await app.inject({
      method: 'POST',
      url: '/api/broker/chat',
      headers: { 'x-api-key': apiKey },
      payload: {
        message: 'How does BrokerForge handle clean-room specs based on my attached spec?',
        attachments: [
          {
            name: 'architecture-notes.md',
            mimeType: 'text/markdown',
            textContent: '# Clean-Room Spec\nRequires HMAC validation and deterministic sandbox tests.',
          },
        ],
        references: [
          {
            kind: 'idea',
            id: SEED_IDS.ideas.fintechTaxLedger,
            label: 'Fintech Reference',
          },
        ],
      },
    });
    expect(firstTurn.statusCode).toBe(200);
    const firstBody = firstTurn.json();
    expect(firstBody.chatId).toBeTruthy();
    expect(firstBody.messages).toHaveLength(2);
    expect(firstBody.messages[0].attachments).toHaveLength(1);
    expect(firstBody.messages[0].references).toHaveLength(1);

    // 2. Append a second turn, then edit the FIRST user message (truncates turn 2!)
    const secondTurn = await app.inject({
      method: 'POST',
      url: '/api/broker/chat',
      headers: { 'x-api-key': apiKey },
      payload: {
        chatId: firstBody.chatId,
        message: 'Second temporary question',
      },
    });
    expect(secondTurn.statusCode).toBe(200);
    expect(secondTurn.json().messages).toHaveLength(4);

    const editedTurn = await app.inject({
      method: 'POST',
      url: '/api/broker/chat',
      headers: { 'x-api-key': apiKey },
      payload: {
        chatId: firstBody.chatId,
        editFromMessageId: firstBody.userMessageId,
        message: 'How does BrokerForge escrow work after editing the first turn?',
      },
    });
    expect(editedTurn.statusCode).toBe(200);
    expect(editedTurn.json().messages).toHaveLength(2);
    expect(editedTurn.json().messages[0].editedAt).toBeTruthy();

    // 3. Feedback, rename, pin, share link, PDF/DOCX/MD exports
    const fbRes = await app.inject({
      method: 'POST',
      url: `/api/broker/messages/${editedTurn.json().assistantMessageId}/feedback`,
      headers: { 'x-api-key': apiKey },
      payload: { feedback: 'up' },
    });
    expect(fbRes.statusCode).toBe(200);
    expect(fbRes.json().message.feedback).toBe('up');

    const patchChat = await app.inject({
      method: 'PATCH',
      url: `/api/broker/chats/${firstBody.chatId}`,
      headers: { 'x-api-key': apiKey },
      payload: { title: 'Pinned Escrow QA', pinned: true, enableShare: true },
    });
    expect(patchChat.statusCode).toBe(200);
    const shareToken = patchChat.json().chat.shareToken;
    expect(shareToken).toBeTruthy();

    const sharedRes = await app.inject({
      method: 'GET',
      url: `/api/broker/share/${shareToken}`,
    });
    expect(sharedRes.statusCode).toBe(200);
    expect(sharedRes.json().chat.title).toBe('Pinned Escrow QA');
    expect(sharedRes.json().messages).toHaveLength(2);

    const pdfExport = await app.inject({
      method: 'GET',
      url: `/api/broker/chats/${firstBody.chatId}/export?format=pdf`,
      headers: { 'x-api-key': apiKey },
    });
    expect(pdfExport.statusCode).toBe(200);
    expect(pdfExport.headers['content-type']).toContain('application/pdf');
    expect(pdfExport.rawPayload.subarray(0, 5).toString('utf8')).toBe('%PDF-');

    const docxExport = await app.inject({
      method: 'GET',
      url: `/api/broker/chats/${firstBody.chatId}/export?format=docx`,
      headers: { 'x-api-key': apiKey },
    });
    expect(docxExport.statusCode).toBe(200);
    expect(docxExport.headers['content-type']).toContain('wordprocessingml.document');
    expect(docxExport.rawPayload.subarray(0, 2).toString('utf8')).toBe('PK');

    const mdExport = await app.inject({
      method: 'GET',
      url: `/api/broker/chats/${firstBody.chatId}/export?format=md`,
      headers: { 'x-api-key': apiKey },
    });
    expect(mdExport.statusCode).toBe(200);
    expect(mdExport.payload).toContain('# Pinned Escrow QA');

    // 4. Buyer Blind Vault Catalog & References endpoints
    const catalogRes = await app.inject({
      method: 'GET',
      url: '/api/buyer/catalog?limit=10',
      headers: { 'x-api-key': apiKey },
    });
    expect(catalogRes.statusCode).toBe(200);
    expect(catalogRes.json().teasers.length).toBeGreaterThan(0);
    expect(catalogRes.json().teasers[0].fullDescription).toBeUndefined();

    const refsRes = await app.inject({
      method: 'GET',
      url: '/api/broker/references',
      headers: { 'x-api-key': apiKey },
    });
    expect(refsRes.statusCode).toBe(200);
    expect(refsRes.json().references.length).toBeGreaterThan(0);

    // 5. Ideator extract-document & withdraw lifecycle
    const extractRes = await app.inject({
      method: 'POST',
      url: '/api/ideas/extract-document',
      headers: { 'x-api-key': apiKey },
      payload: {
        name: 'compliance-idea.md',
        mimeType: 'text/markdown',
        textContent: '# Automated SOC2 Control Mapper\nTeams lose audit evidence across ephemeral clusters.\nBuilds Merkle-verified evidence logs mapped to SOC2 controls automatically.',
      },
    });
    expect(extractRes.statusCode).toBe(200);
    expect(extractRes.json().suggestedDraft.title).toContain('Automated SOC2 Control Mapper');

    const delChat = await app.inject({
      method: 'DELETE',
      url: `/api/broker/chats/${firstBody.chatId}`,
      headers: { 'x-api-key': apiKey },
    });
    expect(delChat.statusCode).toBe(200);
    expect(actor.id).toBeTruthy();
  }, 60_000);
});

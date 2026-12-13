import crypto from 'node:crypto';
import {
  BuyerDiscoveryResponseSchema,
  CleanRoomTaskPacketSchema,
  ComparisonBenchmarkSchema,
  DecomposeProjectResponseSchema,
  IdeaAuditResultSchema,
  JuryConsensusSchema,
  JuryVote,
  VaultIdea,
} from '@brokerforge/shared';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  auditIdea,
  CohereProvider,
  computeTextEmbedding64,
  createLLMRouterFromEnv,
  decomposeAndRoute,
  DeterministicFallbackProvider,
  discoverAndMatch,
  extractJsonFromText,
  generateComparisonBenchmark,
  GroqProvider,
  LLMRouter,
  runAiEmployee,
  synthesizeJuryFeedback,
} from './index.js';

function makeVaultIdea(overrides: Partial<VaultIdea> = {}): VaultIdea {
  const title = overrides.title ?? 'Deterministic Webhook Dead-Letter & Signature Replay Firewall';
  const problemStatement =
    overrides.problemStatement ??
    'API teams lose billing state during brief outages and cannot safely replay encrypted webhook events in staging.';
  const fullDescription =
    overrides.fullDescription ??
    'An edge-deployable webhook relay verifying HMAC-SHA256 signatures, deduplicating retries via idempotency keys, and masking PII fields before staging replay.';
  const emb =
    overrides.embedding ??
    computeTextEmbedding64(`${title} ${problemStatement} ${fullDescription}`);

  return {
    id: overrides.id ?? '20000000-0000-4000-8000-000000000002',
    ideatorId: overrides.ideatorId ?? '10000000-0000-4000-8000-000000000003',
    title,
    redactedSummary:
      overrides.redactedSummary ??
      'Drop-in webhook ingress proxy with HMAC verification and PII-masked staging replay.',
    fullDescription,
    problemStatement,
    domain: overrides.domain ?? 'devtools',
    targetAudience: overrides.targetAudience ?? 'B2B API teams',
    techHints: overrides.techHints ?? ['Fastify', 'PostgreSQL', 'HMAC-SHA256'],
    noveltyScore: overrides.noveltyScore ?? 88,
    feasibilityScore: overrides.feasibilityScore ?? 92,
    semanticUniquenessScore: overrides.semanticUniquenessScore ?? 93,
    antiSpamPassed: overrides.antiSpamPassed ?? true,
    auditRationale: overrides.auditRationale ?? 'Passed uniqueness and feasibility rubric.',
    bountyStatus: overrides.bountyStatus ?? 'conditional_bounty_issued',
    conditionalBountyCredits: overrides.conditionalBountyCredits ?? 150,
    rawIdeaValuationUsd: overrides.rawIdeaValuationUsd ?? 480,
    suggestedBuildBudgetUsd: overrides.suggestedBuildBudgetUsd ?? 1850,
    unlockCostCredits: overrides.unlockCostCredits ?? 40,
    blindMatchLock: overrides.blindMatchLock ?? false,
    exclusiveBuyerId: overrides.exclusiveBuyerId ?? null,
    priorityHash: overrides.priorityHash ?? '0xabc1234567890000ff',
    embedding: emb,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

describe('@brokerforge/ai-broker unit suite', () => {
  it('parses JSON wrapped in reasoning tags and markdown fences', () => {
    const raw = `<think>Evaluating options carefully...</think>
Here is the structured output:
\`\`\`json
{ "status": "ok", "score": 91 }
\`\`\``;
    expect(extractJsonFromText(raw)).toEqual({ status: 'ok', score: 91 });
  });

  it('rotates keys on 429/500, fails over across providers, and never leaks secrets', async () => {
    const secretA = 'gsk_secret_key_alpha_123456';
    const secretB = 'gsk_secret_key_beta_654321';
    const cohereSecret = 'cohere_secret_gamma_999999';

    const calls: string[] = [];
    const groqFetch: typeof fetch = async (_url, init) => {
      const auth = (init?.headers as Record<string, string>)?.authorization ?? '';
      calls.push(`groq:${auth.slice(-6)}`);
      if (auth.includes(secretA)) {
        return new Response(`Rate limited for key ${secretA}`, { status: 429 });
      }
      return new Response(
        JSON.stringify({
          model: 'openai/gpt-oss-20b',
          choices: [{ message: { content: JSON.stringify({ ok: true, source: 'groq-beta' }) } }],
        }),
        { status: 200 }
      );
    };

    const groq = new GroqProvider({
      keys: [secretA, secretB],
      fetchFn: groqFetch,
      cooldownMs: 5000,
    });

    const router = new LLMRouter({ fallbackProvider: new DeterministicFallbackProvider() });
    router.registerProvider(groq);

    const Schema = z.object({ ok: z.boolean(), source: z.string() });
    const res = await router.routeAndGenerateStructured({
      schemaName: 'KeyRotationTest',
      schema: Schema,
      messages: [{ role: 'user', content: 'ping' }],
    });

    expect(res.data).toEqual({ ok: true, source: 'groq-beta' });
    expect(res.providerId).toBe('groq');
    expect(calls).toEqual(['groq:123456', 'groq:654321']);

    // Verify failover when Groq returns 503 on all keys -> Cohere succeeds
    const failingGroq = new GroqProvider({
      keys: [secretA],
      fetchFn: async () => new Response(`Upstream failure ${secretA}`, { status: 503 }),
    });
    const workingCohere = new CohereProvider({
      keys: [cohereSecret],
      fetchFn: async () =>
        new Response(
          JSON.stringify({
            message: { content: [{ text: JSON.stringify({ ok: true, source: 'cohere' }) }] },
          }),
          { status: 200 }
        ),
    });

    const failoverRouter = new LLMRouter({ fallbackProvider: new DeterministicFallbackProvider() });
    failoverRouter.registerProvider(failingGroq);
    failoverRouter.registerProvider(workingCohere);

    const failoverRes = await failoverRouter.routeAndGenerateStructured({
      schemaName: 'FailoverTest',
      schema: Schema,
      messages: [{ role: 'user', content: 'ping' }],
    });
    expect(failoverRes.providerId).toBe('cohere');
    expect(failoverRes.data.source).toBe('cohere');

    const health = await failoverRouter.getProviderHealth();
    const groqHealth = health.find((h) => h.providerId === 'groq');
    expect(groqHealth?.failureCount).toBe(1);
    expect(groqHealth?.lastError).not.toContain(secretA);
    expect(groqHealth?.lastError).toContain('***REDACTED***');
  });

  it('audits ideas: rejects spam and duplicates, rewards novel feasible ideas', async () => {
    const router = createLLMRouterFromEnv({ forceFallbackOnly: true, loadEnv: false });
    const existing = [makeVaultIdea()];

    const spamResult = await auditIdea({
      idea: {
        ideatorId: '10000000-0000-4000-8000-000000000003',
        title: 'asdf test',
        problemStatement: 'lorem ipsum test test test test',
        fullDescription: 'aaaaaaaaaaaaaaaaaaaa free money free money qwerty',
        domain: 'devtools',
        targetAudience: 'anyone',
      },
      existingIdeas: existing,
      router,
    });
    expect(spamResult.antiSpamPassed).toBe(false);
    expect(spamResult.qualifiesForInstantBounty).toBe(false);
    expect(spamResult.conditionalBountyCredits).toBe(0);

    const duplicateResult = await auditIdea({
      idea: {
        ideatorId: '10000000-0000-4000-8000-000000000004',
        title: 'Deterministic Webhook Dead-Letter & Signature Replay Firewall',
        problemStatement:
          'API teams lose billing state during brief outages and cannot safely replay encrypted webhook events in staging.',
        fullDescription:
          'An edge-deployable webhook relay verifying HMAC-SHA256 signatures, deduplicating retries via idempotency keys, and masking PII fields before staging replay.',
        domain: 'devtools',
        targetAudience: 'B2B API teams',
        techHints: ['Fastify', 'PostgreSQL'],
      },
      existingIdeas: existing,
      router,
    });
    expect(duplicateResult.maxSimilarityScore).toBeGreaterThanOrEqual(0.85);
    expect(duplicateResult.qualifiesForInstantBounty).toBe(false);
    expect(duplicateResult.conditionalBountyCredits).toBe(0);

    const novelResult = await auditIdea({
      idea: {
        ideatorId: '10000000-0000-4000-8000-000000000003',
        title: 'Postgres Lock-Contention & Zero-Downtime Migration Dry-Runner',
        problemStatement:
          'Production schema migrations routinely trigger unexpected table lock queues and outage cascades under live traffic.',
        fullDescription:
          'Clones production pg_stat_statements lock profiles into ephemeral shadow branches, simulates DDL migrations under synthetic concurrent query loads, and emits lock-wait risk proofs before CI merge.',
        domain: 'devtools',
        targetAudience: 'Backend platform engineers managing PostgreSQL clusters',
        techHints: ['PostgreSQL', 'TypeScript', 'Lock Analyzer', 'GitHub Action'],
      },
      existingIdeas: existing,
      router,
    });
    expect(IdeaAuditResultSchema.parse(novelResult)).toEqual(novelResult);
    expect(novelResult.antiSpamPassed).toBe(true);
    expect(novelResult.qualifiesForInstantBounty).toBe(true);
    expect(novelResult.conditionalBountyCredits).toBeGreaterThan(100);
    expect(novelResult.rawIdeaValuationUsd).toBeGreaterThan(0);
    expect(novelResult.suggestedBuildBudgetUsd).toBeGreaterThan(0);
    expect(novelResult.redactedSummary).not.toContain('10000000-0000-4000-8000-000000000003');
  });

  it('performs blind buyer discovery without leaking full specs, titles, or exclusive ideas', async () => {
    const router = createLLMRouterFromEnv({ forceFallbackOnly: true, loadEnv: false });
    const buyerA = '10000000-0000-4000-8000-000000000001';
    const buyerB = '10000000-0000-4000-8000-000000000002';

    const ideas: VaultIdea[] = [
      makeVaultIdea({
        id: '20000000-0000-4000-8000-000000000001',
        title: 'Secret Webhook Replay Firewall Title',
        fullDescription: 'ULTRA CONFIDENTIAL WEBHOOK SOURCE ARCHITECTURE',
        domain: 'devtools',
        suggestedBuildBudgetUsd: 1850,
      }),
      makeVaultIdea({
        id: '20000000-0000-4000-8000-000000000003',
        title: 'Exclusive Locked Fintech Tax Engine',
        redactedSummary: 'Tax ledger locked by another buyer.',
        domain: 'fintech',
        bountyStatus: 'vault_locked_exclusive',
        blindMatchLock: true,
        exclusiveBuyerId: buyerB,
      }),
    ];

    const res = await discoverAndMatch({
      request: {
        buyerId: buyerA,
        goal: 'Need reliable webhook HMAC verification and replay protection for B2B APIs',
        budgetUsd: 2200,
        timelineDays: 14,
        domain: 'devtools',
        desiredAsset: 'polished_product',
      },
      vaultIdeas: ideas,
      router,
    });

    expect(BuyerDiscoveryResponseSchema.parse(res)).toEqual(res);
    expect(res.matches).toHaveLength(1);
    expect(res.matches[0].ideaId).toBe('20000000-0000-4000-8000-000000000001');
    expect(res.matches[0].fitScore).toBeGreaterThanOrEqual(65);
    expect((res.matches[0] as Record<string, unknown>).fullDescription).toBeUndefined();
    expect((res.matches[0] as Record<string, unknown>).ideatorId).toBeUndefined();
    expect(res.discoverySummary).not.toContain('Secret Webhook Replay Firewall Title');
    expect(res.discoverySummary).not.toContain('ULTRA CONFIDENTIAL WEBHOOK SOURCE ARCHITECTURE');
  });

  it('decomposes projects into clean-room role packets with Human vs AI routing', async () => {
    const router = createLLMRouterFromEnv({ forceFallbackOnly: true, loadEnv: false });
    const projectId = '30000000-0000-4000-8000-000000000001';

    const res = await decomposeAndRoute({
      request: {
        projectId,
        title: 'Webhook Signature Firewall',
        buyerGoal:
          'Build webhook HMAC verification for buyer@acme.com and handle @marcus_dev cleanly.',
        domain: 'devtools',
        budgetUsd: 1850,
        timelineDays: 10,
      },
      extraRedactedTerms: ['Maya Lin'],
      router,
    });

    expect(DecomposeProjectResponseSchema.parse(res)).toEqual(res);
    expect(res.packets.length).toBeGreaterThanOrEqual(4);

    const kinds = new Set(res.packets.map((p) => p.taskKind));
    expect(kinds.has('build')).toBe(true);
    expect(kinds.has('qa')).toBe(true);
    expect(kinds.has('analytics')).toBe(true);
    expect(kinds.has('marketing')).toBe(true);

    // Zero L1 tasks and zero peer/email leaks
    for (const pkt of res.packets) {
      expect(CleanRoomTaskPacketSchema.parse(pkt)).toEqual(pkt);
      expect(['L2', 'L3', 'L4', 'L5']).toContain(pkt.requiredLevel);
      expect(pkt.objective).not.toContain('buyer@acme.com');
      expect(pkt.objective).not.toContain('@marcus_dev');
      expect((pkt as Record<string, unknown>).claimedByActorId).toBeUndefined();
    }

    const aiPackets = res.packets.filter((p) => p.executionMode === 'internal_ai_employee');
    const humanPackets = res.packets.filter((p) => p.executionMode === 'human_or_agent');
    expect(aiPackets.length).toBeGreaterThanOrEqual(1);
    expect(humanPackets.length).toBeGreaterThanOrEqual(1);

    // Also verify $2000 budget scales AI threshold naturally so analytics routes to AI employee
    const midBudgetRes = await decomposeAndRoute({
      request: {
        projectId,
        title: 'CI Lock Simulator',
        buyerGoal: 'Simulate PostgreSQL lock contention in CI before merge',
        domain: 'devtools',
        budgetUsd: 2000,
        timelineDays: 10,
      },
      router,
    });
    expect(
      midBudgetRes.packets.some((p) => p.executionMode === 'internal_ai_employee')
    ).toBe(true);
  });

  it('runs autonomous AI employee across packet kinds including revision feedback', async () => {
    const router = createLLMRouterFromEnv({ forceFallbackOnly: true, loadEnv: false });
    const decomp = await decomposeAndRoute({
      request: {
        projectId: '30000000-0000-4000-8000-000000000001',
        title: 'Telemetry & QA Bundle',
        buyerGoal: 'Generate zero-PII webhook analytics and QA suite',
        domain: 'devtools',
        budgetUsd: 1400,
        timelineDays: 7,
      },
      router,
    });

    const analyticsPacket = decomp.packets.find((p) => p.taskKind === 'analytics')!;
    const result = await runAiEmployee({
      packet: analyticsPacket,
      revisionFeedback: 'Include p95 latency alert threshold <= 450ms',
      router,
    });

    expect(result.isAiEmployee).toBe(true);
    expect(result.taskId).toBe(analyticsPacket.id);
    expect(result.deliverableArtifact).toHaveProperty('eventSchema');
    expect(result.deliverableArtifact).toHaveProperty('sqlKpis');
    expect(result.sandboxLogs.some((l) => l.includes('revision'))).toBe(true);
    expect(result.artifactHash).toMatch(/^0x[0-9a-f]{64}$/);
  });

  it('synthesizes L1 jury consensus, down-weights outliers/spam, and creates sanitized revision tickets', async () => {
    const router = createLLMRouterFromEnv({ forceFallbackOnly: true, loadEnv: false });
    const subId = crypto.randomUUID();
    const projId = crypto.randomUUID();

    const makeVote = (
      jurorId: string,
      score: number,
      passed: boolean,
      defects: string[],
      requestedChanges: string[],
      strengths: string[] = ['Clear module boundaries and passing unit checks']
    ): JuryVote => ({
      id: crypto.randomUUID(),
      submissionId: subId,
      projectId: projId,
      jurorActorId: jurorId,
      score,
      passed,
      structuredComments: {
        strengths,
        defects,
        requestedChanges,
        confidence: 0.9,
      },
      outlierWeight: 1,
      createdAt: new Date().toISOString(),
    });

    // Failing consensus with an outlier spam juror voting 99 ("lgtm")
    const juror1 = '10000000-0000-4000-8000-000000000009';
    const juror2 = '10000000-0000-4000-8000-000000000010';
    const spamJuror = '10000000-0000-4000-8000-000000000011';

    const failedConsensus = await synthesizeJuryFeedback({
      submissionId: subId,
      projectId: projId,
      votes: [
        makeVote(juror1, 62, false, ['Missing timestamp skew guard'], ['Add 300s replay window']),
        makeVote(juror2, 65, false, ['PII masking skips nested fields'], ['Mask nested email keys']),
        makeVote(spamJuror, 99, true, [], [], ['lgtm']),
      ],
      router,
    });

    expect(JuryConsensusSchema.parse({
      submissionId: failedConsensus.submissionId,
      projectId: failedConsensus.projectId,
      weightedScore: failedConsensus.weightedScore,
      voteCount: failedConsensus.voteCount,
      passed: failedConsensus.passed,
      synthesizedRevisionTicket: failedConsensus.synthesizedRevisionTicket,
      cleanRoomRevisionPrompt: failedConsensus.cleanRoomRevisionPrompt,
      outlierJurorIds: failedConsensus.outlierJurorIds,
    })).toBeTruthy();

    expect(failedConsensus.outlierJurorIds).toContain(spamJuror);
    expect(failedConsensus.passed).toBe(false);
    expect(failedConsensus.weightedScore).toBeLessThan(75);
    expect(failedConsensus.synthesizedRevisionTicket).toContain('300s replay window');
    expect(failedConsensus.cleanRoomRevisionPrompt).not.toContain(juror1);
    expect(failedConsensus.cleanRoomRevisionPrompt).not.toContain(spamJuror);

    // Passing consensus
    const passedConsensus = await synthesizeJuryFeedback({
      submissionId: subId,
      projectId: projId,
      votes: [
        makeVote(juror1, 89, true, [], ['Optional cleanup']),
        makeVote(juror2, 85, true, [], []),
        makeVote(spamJuror, 92, true, [], [], ['Solid replay tests and clean constant-time HMAC']),
      ],
      router,
    });
    expect(passedConsensus.passed).toBe(true);
    expect(passedConsensus.weightedScore).toBeGreaterThanOrEqual(85);
    expect(passedConsensus.synthesizedRevisionTicket).toBeNull();
  });

  it('generates transparent 3-way buyer comparison benchmarks summing to exact budget', async () => {
    const benchmark = await generateComparisonBenchmark({
      budgetUsd: 2400,
      domain: 'fintech',
      productTier: 'mvp',
    });

    expect(ComparisonBenchmarkSchema.parse(benchmark)).toEqual(benchmark);
    expect(benchmark.brokerforge.estimatedTotalUsd).toBe(2400);
    const bfSum = benchmark.brokerforge.lineItems.reduce((s, x) => s + x.costUsd, 0);
    expect(bfSum).toBe(2400);
    expect(benchmark.brokerforge.includesIdeationVault).toBe(true);
    expect(benchmark.brokerforge.includesIpProvenance).toBe(true);
    expect(benchmark.upwork.includesIdeationVault).toBe(false);
    expect(benchmark.cursorSolo.independentQaScore).toBeLessThan(benchmark.brokerforge.independentQaScore);
    expect(benchmark.cursorSolo.buyerManagementHours).toBeGreaterThan(benchmark.brokerforge.buyerManagementHours);
  });
});

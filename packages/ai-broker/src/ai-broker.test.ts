import crypto from 'node:crypto';
import {
  BuyerDiscoveryResponseSchema,
  CleanRoomTaskPacketSchema,
  ComparisonBenchmarkSchema,
  DecomposeProjectResponseSchema,
  IdeaAuditResultSchema,
  JuryConsensusSchema,
  JuryVote,
  SandboxProvider,
  VaultIdea,
} from '@brokerforge/shared';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  auditIdea,
  CohereProvider,
  computeTextEmbedding128,
  createLLMRouterFromEnv,
  decomposeAndRoute,
  DeterministicFallbackProvider,
  discoverAndMatch,
  extractJsonFromText,
  generateComparisonBenchmark,
  GroqProvider,
  LLMRouter,
  OpenRouterProvider,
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
    computeTextEmbedding128(`${title} ${problemStatement} ${fullDescription}`);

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
      allowFallback: true,
    });

    expect(result.isAiEmployee).toBe(true);
    expect(result.taskId).toBe(analyticsPacket.id);
    expect(result.deliverableArtifact).toHaveProperty('eventSchema');
    expect(result.deliverableArtifact).toHaveProperty('sqlKpis');
    expect(result.sandboxLogs.some((l) => l.includes('revision'))).toBe(true);
    expect(result.sandboxLogs.some((l) => l.includes('Verified') && l.includes('(0 errors)'))).toBe(false);
    expect((result.testResults as { sandboxExecuted?: boolean }).sandboxExecuted).toBe(false);
    expect((result.testResults as { selfReportedChecksCount?: number }).selfReportedChecksCount).toBeGreaterThan(0);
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

  it('computes L2-normalized 128-dim OpenRouter embeddings with SHA-256 caching and router fallback rules', async () => {
    let fetchCount = 0;
    const seenPayloads: Array<Record<string, unknown>> = [];
    const mockFetch: typeof fetch = async (url, init) => {
      fetchCount++;
      expect(String(url)).toBe('https://openrouter.ai/api/v1/embeddings');
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      seenPayloads.push(body);
      const inputs = Array.isArray(body.input) ? (body.input as string[]) : [String(body.input)];
      return new Response(
        JSON.stringify({
          data: inputs.map((txt, index) => ({
            index,
            embedding: Array.from({ length: 128 }, (_, j) => (j + 1) * (txt.includes('alpha') ? 2 : 3)),
          })),
        }),
        { status: 200 }
      );
    };

    const openRouter = new OpenRouterProvider({
      keys: ['or_test_key_001'],
      fetchFn: mockFetch,
    });

    const vec1 = await openRouter.embedText('  alpha   webhook verifier  ');
    const vec2 = await openRouter.embedText('alpha webhook verifier');
    expect(vec1).toHaveLength(128);
    const norm = Math.sqrt(vec1.reduce((acc, v) => acc + v * v, 0));
    expect(norm).toBeCloseTo(1, 6);
    expect(vec2).toEqual(vec1);
    expect(fetchCount).toBe(1);
    expect(seenPayloads[0].model).toBe('nvidia/nemotron-3.5-embed-1b:free');
    expect(seenPayloads[0].dimensions).toBe(128);

    const batch = await openRouter.embedTexts([
      'alpha webhook verifier',
      'beta migration simulator',
      'beta   migration simulator',
    ]);
    expect(batch).toHaveLength(3);
    expect(batch[0]).toEqual(vec1);
    expect(batch[1]).toEqual(batch[2]);
    expect(fetchCount).toBe(2);
    expect(seenPayloads[1].input).toBe('beta migration simulator');

    // Router skips providers without embedText and invokes OpenRouterProvider
    const groqWithoutEmbed = new GroqProvider({ keys: ['gsk_test_123'] });
    const liveRouter = new LLMRouter({ fallbackProvider: null });
    liveRouter.registerProvider(groqWithoutEmbed);
    liveRouter.registerProvider(openRouter);
    const routedVec = await liveRouter.embedText('alpha webhook verifier');
    expect(routedVec).toEqual(vec1);
    expect(fetchCount).toBe(2);

    // Router with fallbackProvider: null throws when embedding provider fails
    const failingOpenRouter = new OpenRouterProvider({
      keys: ['or_test_fail'],
      fetchFn: async () => new Response('upstream error', { status: 503 }),
    });
    const strictRouter = new LLMRouter({ fallbackProvider: null });
    strictRouter.registerProvider(failingOpenRouter);
    await expect(strictRouter.embedText('fail me')).rejects.toThrow(/All LLM providers failed/);

    // Router with active fallbackProvider delegates to computeTextEmbedding128 when remote fails
    const fallbackRouter = new LLMRouter({ fallbackProvider: new DeterministicFallbackProvider() });
    fallbackRouter.registerProvider(failingOpenRouter);
    const fallbackVec = await fallbackRouter.embedText('fallback 128 test');
    expect(fallbackVec).toHaveLength(128);
    expect(fallbackVec).toEqual(computeTextEmbedding128('fallback 128 test'));
  });

  it('runs attached SandboxProvider in runAiEmployee and enforces allowFallback gating across modules', async () => {
    const failingRouter = new LLMRouter({ fallbackProvider: null });
    const openRouterFailing = new OpenRouterProvider({
      keys: ['or_test_fail'],
      fetchFn: async () => new Response('service unavailable', { status: 503 }),
    });
    failingRouter.registerProvider(openRouterFailing);

    const packet = CleanRoomTaskPacketSchema.parse({
      id: '40000000-0000-4000-8000-000000000099',
      projectId: '30000000-0000-4000-8000-000000000099',
      taskKind: 'build',
      title: 'Clean-Room HMAC Module',
      objective: 'Verify signed webhook payloads in constant time.',
      inputContract: { rawBody: 'Buffer', sig: 'string' },
      outputContract: { verified: 'boolean' },
      acceptanceCriteria: ['Uses timingSafeEqual'],
      sanitizedContext: 'Isolated module',
      requiredLevel: 'L2',
      bountyUsdc: 120,
      executionMode: 'internal_ai_employee',
      status: 'open',
      revisionInstructions: null,
      deadlineAt: null,
    });

    // runAiEmployee gates buildDeterministicDeliverable strictly behind allowFallback === true
    await expect(runAiEmployee({ packet, router: failingRouter })).rejects.toThrow();
    await expect(
      runAiEmployee({ packet, router: failingRouter, allowFallback: false })
    ).rejects.toThrow();

    // When sandbox IS passed with a real/valid deliverable, runAiEmployee attaches real sandbox logs & testResults
    let sandboxCalledWithTaskId = '';
    const mockSandbox: SandboxProvider = {
      async runCheck() {
        throw new Error('unused');
      },
      async executeArtifactTest(input) {
        sandboxCalledWithTaskId = input.taskId;
        return {
          runId: 'sbx-test-001',
          passed: true,
          exitCode: 0,
          durationMs: 42,
          logs: ['[sandbox:tsc] Compiled 2 file(s) with 0 diagnostics', '[vitest-shim] PASS 2/2'],
          summary: 'TypeScript compiled cleanly and 2/2 isolated test(s) passed in 42ms',
        };
      },
      async getRunLogs() {
        return [];
      },
    };

    const sbxRes = await runAiEmployee({
      packet,
      router: failingRouter,
      sandbox: mockSandbox,
      allowFallback: true,
    });
    expect(sandboxCalledWithTaskId).toBe(packet.id);
    expect((sbxRes.testResults as { verifiedBySandbox?: boolean }).verifiedBySandbox).toBe(true);
    expect((sbxRes.testResults as { sandboxExecuted?: boolean }).sandboxExecuted).toBe(true);
    expect((sbxRes.testResults as { exitCode?: number }).exitCode).toBe(0);
    expect(sbxRes.sandboxLogs.some((l) => l.includes('sbx-test-001'))).toBe(true);
    expect(sbxRes.sandboxLogs.some((l) => l.includes('[sandbox] Verified 2/2 automated contract checks'))).toBe(false);

    // allowFallback: false cleanly surfaces errors across ideaAuditor, buyerMatcher, taskDecomposer, jurySynthesizer
    await expect(
      auditIdea({
        idea: {
          title: 'Distributed Postgres Lock Simulation Engine',
          problemStatement: 'DDL schema migrations cause unexpected table lock outages in production clusters.',
          fullDescription: 'Replays anonymized lock signatures against shadow Postgres containers before CI merge.',
          domain: 'devtools',
          targetAudience: 'Database reliability teams',
        },
        router: failingRouter,
        allowFallback: false,
      })
    ).rejects.toThrow();

    await expect(
      discoverAndMatch({
        request: {
          goal: 'Need a clean-room webhook verification firewall',
          budgetUsd: 2000,
          timelineDays: 10,
          domain: 'devtools',
          desiredAsset: 'polished_product',
        },
        vaultIdeas: [makeVaultIdea()],
        router: failingRouter,
        allowFallback: false,
      })
    ).rejects.toThrow();

    await expect(
      decomposeAndRoute({
        request: {
          projectId: '30000000-0000-4000-8000-000000000099',
          title: 'Webhook Firewall',
          buyerGoal: 'Verify HMAC webhooks cleanly',
          domain: 'devtools',
          budgetUsd: 1800,
          timelineDays: 10,
        },
        router: failingRouter,
        allowFallback: false,
      })
    ).rejects.toThrow();

    const subId = crypto.randomUUID();
    const projId = crypto.randomUUID();
    await expect(
      synthesizeJuryFeedback({
        submissionId: subId,
        projectId: projId,
        votes: [
          {
            id: crypto.randomUUID(),
            submissionId: subId,
            projectId: projId,
            jurorActorId: '10000000-0000-4000-8000-000000000009',
            score: 55,
            passed: false,
            structuredComments: {
              strengths: ['Good structure'],
              defects: ['Missing signature check'],
              requestedChanges: ['Implement timingSafeEqual'],
              confidence: 0.9,
            },
            outlierWeight: 1,
            createdAt: new Date().toISOString(),
          },
        ],
        router: failingRouter,
        allowFallback: false,
      })
    ).rejects.toThrow();
  });

  it('grounds benchmarkEngine in live platformMetrics and uses options.router to refine market comparison', async () => {
    const mockOpenRouter = new OpenRouterProvider({
      keys: ['or_bench_mock'],
      fetchFn: async () =>
        new Response(
          JSON.stringify({
            model: 'openrouter/free',
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    recommendationSummary:
                      'Grounded in 6 live DB projects, BrokerForge keeps spend fixed at $2400 while delivering ~90/100 jury-verified QA in ~8 days vs higher Upwork coordination and solo Cursor risk.',
                    brokerforgeTradeoffNote: 'Clean-room packet handoffs benefit from clear acceptance criteria upfront.',
                    upworkAdjustments: {
                      estimatedTimelineDays: 25,
                      buyerManagementHours: 24,
                      tradeoffNote: 'Regulated fintech compliance requires extra manual security vetting on Upwork.',
                    },
                    cursorAdjustments: {
                      estimatedTimelineDays: 28,
                      buyerManagementHours: 54,
                      tradeoffNote: 'Solo prompting lacks independent adversarial verification for fintech cryptography.',
                    },
                  }),
                },
              },
            ],
          }),
          { status: 200 }
        ),
    });
    const benchRouter = new LLMRouter({ fallbackProvider: null });
    benchRouter.registerProvider(mockOpenRouter);

    const bench = await generateComparisonBenchmark(
      { budgetUsd: 2400, domain: 'fintech', productTier: 'mvp' },
      {
        router: benchRouter,
        platformMetrics: {
          sampleProjects: 6,
          avgProjectBudgetUsd: 2150,
          avgTaskBountyUsd: 380,
          avgJuryScore: 91.5,
          avgTasksPerProject: 4.5,
        },
      }
    );

    expect(ComparisonBenchmarkSchema.parse(bench)).toEqual(bench);
    expect(bench.brokerforge.estimatedTotalUsd).toBe(2400);
    expect(bench.brokerforge.lineItems.reduce((s, x) => s + x.costUsd, 0)).toBe(2400);
    expect(bench.brokerforge.independentQaScore).toBe(91);
    expect(bench.brokerforge.risksAndTradeoffs.some((r) => r.includes('6 live BrokerForge DB project(s)'))).toBe(true);
    expect(bench.recommendationSummary).toContain('Grounded in 6 live DB projects');
    expect(bench.upwork.estimatedTimelineDays).toBe(25);
    expect(bench.cursorSolo.buyerManagementHours).toBe(54);
  });

  it('OpenRouterProvider disables reasoning by default and retries on empty reasoning-length completions', async () => {
    const calls: Array<Record<string, unknown>> = [];
    const provider = new OpenRouterProvider({
      keys: ['or_reasoning_retry_mock'],
      fetchFn: async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        calls.push(body);
        if (calls.length === 1) {
          return new Response(
            JSON.stringify({
              model: 'meta/muse-ember-1.1:free',
              choices: [
                {
                  finish_reason: 'length',
                  message: { content: null, reasoning: 'thinking...' },
                },
              ],
            }),
            { status: 200 }
          );
        }
        return new Response(
          JSON.stringify({
            model: 'nvidia/nemotron-3.5-lightning:free',
            choices: [
              {
                finish_reason: 'stop',
                message: { content: '{"ok":true}' },
              },
            ],
          }),
          { status: 200 }
        );
      },
    });

    const result = await provider.generateText({
      messages: [{ role: 'user', content: 'ping' }],
      maxTokens: 500,
    });

    expect(calls.length).toBe(2);
    expect(calls[0].reasoning).toEqual({ enabled: false });
    expect(calls[1].max_tokens).toBeGreaterThanOrEqual(3200);
    expect(result.text).toBe('{"ok":true}');
  });
});

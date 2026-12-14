import {
  IdeaAuditResultSchema,
  BuyerDiscoveryResponseSchema,
  DecomposeProjectResponseSchema,
} from '@brokerforge/shared';
import {
  auditIdea,
  createLLMRouterFromEnv,
  decomposeAndRoute,
  discoverAndMatch,
  runAiEmployee,
  synthesizeJuryFeedback,
  VaultIdeaCorpusItem,
  computeTextEmbedding128,
} from './index.js';
import { z } from 'zod';

async function main() {
  const router = createLLMRouterFromEnv();
  console.log('Running live LLM provider smoke check across configured .env providers...\n');

  const PingSchema = z.object({ status: z.string(), providerNote: z.string() });
  const succeededProviders: string[] = [];

  for (const provider of router.getProviders()) {
    const healthBefore = await provider.healthCheck();
    if (healthBefore.configuredKeys === 0) {
      console.log(`- ${provider.id}: skipped (0 keys)`);
      continue;
    }
    try {
      const res = await provider.generateStructuredJSON({
        schemaName: 'LivePing',
        schema: PingSchema,
        messages: [
          {
            role: 'user',
            content: 'Return JSON {"status":"ok","providerNote":"ready"}',
          },
        ],
      });
      console.log(`- ${provider.id}: PASS (${res.latencyMs}ms, model=${res.model}) -> ${JSON.stringify(res.data)}`);
      succeededProviders.push(provider.id);
    } catch (err) {
      console.log(`- ${provider.id}: FAIL -> ${(err as Error).message}`);
    }
  }

  console.log('\nRunning live end-to-end Broker workflow via LLMRouter...');
  const vaultIdeaText =
    'Deterministic Webhook Dead-Letter & Signature Replay Firewall for B2B APIs';
  const existingVault: VaultIdeaCorpusItem[] = [
    {
      id: '20000000-0000-4000-8000-000000000002',
      title: 'Deterministic Webhook Dead-Letter & Signature Replay Firewall',
      redactedSummary:
        'Drop-in webhook ingress proxy with HMAC verification and PII-masked staging replay.',
      domain: 'devtools',
      embedding: computeTextEmbedding128(vaultIdeaText),
    },
  ];

  const audit = await auditIdea({
    idea: {
      ideatorId: '10000000-0000-4000-8000-000000000003',
      title: 'PostgreSQL Lock-Queue Dry-Run Simulator for Zero-Downtime CI Migrations',
      problemStatement:
        'Engineering teams suffer production outages when DDL migrations block live transactional traffic due to unexpected lock escalation.',
      fullDescription:
        'Connects to anonymized pg_stat_statements lock signatures, spins up ephemeral Postgres replicas, replays simulated read/write load alongside proposed migrations, and outputs lock-duration risk proofs.',
      domain: 'devtools',
      targetAudience: 'Platform engineering teams operating production PostgreSQL',
      techHints: ['PostgreSQL', 'TypeScript', 'Lock Telemetry', 'GitHub Action'],
    },
    existingIdeas: existingVault,
    router,
  });
  IdeaAuditResultSchema.parse(audit);
  console.log(
    `[auditIdea] provider=${audit.providerUsed} qualifies=${audit.qualifiesForInstantBounty} novelty=${audit.noveltyScore} feasibility=${audit.feasibilityScore} credits=${audit.conditionalBountyCredits}`
  );

  const discovery = await discoverAndMatch({
    request: {
      buyerId: '10000000-0000-4000-8000-000000000001',
      goal: 'Need safe CI database migration verification to stop production lock outages',
      budgetUsd: 2200,
      timelineDays: 12,
      domain: 'devtools',
      desiredAsset: 'polished_product',
    },
    vaultIdeas: [
      {
        id: '20000000-0000-4000-8000-000000000099',
        ideatorId: '10000000-0000-4000-8000-000000000003',
        title: 'PostgreSQL Lock-Queue Dry-Run Simulator',
        redactedSummary: audit.redactedSummary,
        fullDescription: 'FULL SECRET SPEC...',
        problemStatement: 'DDL migrations cause lock queues in production',
        domain: 'devtools',
        targetAudience: 'Platform engineers',
        techHints: ['PostgreSQL', 'TypeScript'],
        noveltyScore: audit.noveltyScore,
        feasibilityScore: audit.feasibilityScore,
        semanticUniquenessScore: audit.semanticUniquenessScore,
        antiSpamPassed: true,
        auditRationale: audit.auditRationale,
        bountyStatus: 'conditional_bounty_issued',
        conditionalBountyCredits: audit.conditionalBountyCredits,
        rawIdeaValuationUsd: audit.rawIdeaValuationUsd,
        suggestedBuildBudgetUsd: audit.suggestedBuildBudgetUsd,
        unlockCostCredits: 50,
        blindMatchLock: false,
        exclusiveBuyerId: null,
        priorityHash: '0x1234567890abcdef1234567890abcdef',
        embedding: computeTextEmbedding128('PostgreSQL Lock-Queue Dry-Run Simulator DDL migrations'),
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    ],
    router,
  });
  BuyerDiscoveryResponseSchema.parse(discovery);
  console.log(
    `[discoverAndMatch] provider=${discovery.providerUsed} matches=${discovery.matches.length} topFit=${discovery.matches[0]?.fitScore}`
  );

  const decomposed = await decomposeAndRoute({
    request: {
      projectId: '30000000-0000-4000-8000-000000000099',
      title: 'Postgres Migration Lock Simulator',
      buyerGoal: 'Verify DDL migrations against live lock simulation in CI before merge',
      domain: 'devtools',
      budgetUsd: 2000,
      timelineDays: 10,
    },
    router,
  });
  DecomposeProjectResponseSchema.parse(decomposed);
  console.log(
    `[decomposeAndRoute] provider=${decomposed.providerUsed} packets=${decomposed.packets.length} ai=${
      decomposed.packets.filter((p) => p.executionMode === 'internal_ai_employee').length
    }`
  );

  const aiPacket =
    decomposed.packets.find((p) => p.executionMode === 'internal_ai_employee') ??
    decomposed.packets[0];
  const aiExec = await runAiEmployee({ packet: aiPacket, router });
  console.log(
    `[runAiEmployee] provider=${aiExec.providerUsed} taskKind=${aiPacket.taskKind} checksReported=${
      (aiExec.testResults as { passed?: number; selfReportedChecksCount?: number }).passed ??
      (aiExec.testResults as { selfReportedChecksCount?: number }).selfReportedChecksCount ??
      0
    }`
  );

  const jury = await synthesizeJuryFeedback({
    submissionId: '50000000-0000-4000-8000-000000000099',
    projectId: '30000000-0000-4000-8000-000000000099',
    votes: [
      {
        id: '60000000-0000-4000-8000-000000000011',
        submissionId: '50000000-0000-4000-8000-000000000099',
        projectId: '30000000-0000-4000-8000-000000000099',
        jurorActorId: '10000000-0000-4000-8000-000000000009',
        score: 64,
        passed: false,
        structuredComments: {
          strengths: ['Clean lock query parser'],
          defects: ['Missing timeout guard on lock simulation loop'],
          requestedChanges: ['Enforce maxLockWaitMs parameter with clean error exit'],
          confidence: 0.9,
        },
        outlierWeight: 1,
        createdAt: new Date().toISOString(),
      },
      {
        id: '60000000-0000-4000-8000-000000000012',
        submissionId: '50000000-0000-4000-8000-000000000099',
        projectId: '30000000-0000-4000-8000-000000000099',
        jurorActorId: '10000000-0000-4000-8000-000000000010',
        score: 66,
        passed: false,
        structuredComments: {
          strengths: ['Deterministic JSON report output'],
          defects: ['Does not handle ACCESS EXCLUSIVE lock chains'],
          requestedChanges: ['Emit blocking_pids list in simulation report'],
          confidence: 0.85,
        },
        outlierWeight: 1,
        createdAt: new Date().toISOString(),
      },
    ],
    router,
  });
  console.log(
    `[synthesizeJuryFeedback] provider=${jury.providerUsed} passed=${jury.passed} score=${jury.weightedScore} ticket=${jury.synthesizedRevisionTicket?.slice(0, 90)}`
  );

  console.log('\nLive Providers Passed:', succeededProviders.join(', ') || 'none');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

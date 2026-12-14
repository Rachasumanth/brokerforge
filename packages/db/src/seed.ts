import {
  computeSha256Hex,
  computeTextEmbedding128,
  formatPgVector,
  hashApiKey,
  query,
  withTransaction,
} from './client.js';
import { runMigrations } from './migrate.js';

export const SEED_IDS = {
  actors: {
    buyerHuman: '10000000-0000-4000-8000-000000000001',
    buyerAgent: '10000000-0000-4000-8000-000000000002',
    ideatorHuman: '10000000-0000-4000-8000-000000000003',
    ideatorAgent: '10000000-0000-4000-8000-000000000004',
    workerDevL3: '10000000-0000-4000-8000-000000000005',
    workerQaAgentL2: '10000000-0000-4000-8000-000000000006',
    workerAnalyticsL2: '10000000-0000-4000-8000-000000000007',
    workerMarketerL2: '10000000-0000-4000-8000-000000000008',
    juryL1Alice: '10000000-0000-4000-8000-000000000009',
    juryL1Bob: '10000000-0000-4000-8000-000000000010',
    juryL1Agent: '10000000-0000-4000-8000-000000000011',
    platformTreasury: '10000000-0000-4000-8000-000000000099',
  },
  ideas: {
    fintechTaxLedger: '20000000-0000-4000-8000-000000000001',
    devtoolsWebhookReplay: '20000000-0000-4000-8000-000000000002',
    healthtechPriorAuth: '20000000-0000-4000-8000-000000000003',
    ecommerceMarginRadar: '20000000-0000-4000-8000-000000000004',
  },
  projects: {
    webhookRelayCommission: '30000000-0000-4000-8000-000000000001',
  },
  tasks: {
    buildCoreRelay: '40000000-0000-4000-8000-000000000001',
    qaReplaySuite: '40000000-0000-4000-8000-000000000002',
    analyticsFunnelSpec: '40000000-0000-4000-8000-000000000003',
    marketingLaunchPack: '40000000-0000-4000-8000-000000000004',
  },
  submissions: {
    buildCoreRelaySub: '50000000-0000-4000-8000-000000000001',
  },
  juryVotes: {
    voteAlice: '60000000-0000-4000-8000-000000000001',
    voteBob: '60000000-0000-4000-8000-000000000002',
  },
  ossRepos: {
    sdkTs: '70000000-0000-4000-8000-000000000001',
    sandboxRunner: '70000000-0000-4000-8000-000000000002',
  },
  ossTickets: {
    sdkRetryTicket: '80000000-0000-4000-8000-000000000001',
    sdkHmacTicket: '80000000-0000-4000-8000-000000000002',
    sandboxTimeoutTicket: '80000000-0000-4000-8000-000000000003',
    sandboxJsonReporter: '80000000-0000-4000-8000-000000000004',
  },
};

export const DEMO_API_KEYS = {
  buyerHuman: 'bf_demo_buyer_human_key_001',
  buyerAgent: 'bf_demo_buyer_agent_key_002',
  ideatorHuman: 'bf_demo_ideator_human_key_003',
  workerDevL3: 'bf_demo_worker_dev_key_005',
  workerQaAgentL2: 'bf_demo_worker_qa_agent_006',
  juryL1Alice: 'bf_demo_jury_alice_key_009',
};

export async function seedDatabase(): Promise<{
  actorsSeeded: number;
  ideasSeeded: number;
  ossReposSeeded: number;
  ossTicketsSeeded: number;
  jurySubmissionsSeeded: number;
}> {
  await runMigrations();

  await withTransaction(async (client) => {
    const actors = [
      {
        id: SEED_IDS.actors.buyerHuman,
        handle: 'maya_venture_buyer',
        displayName: 'Maya Lin (Venture Buyer)',
        actorKind: 'human',
        roles: ['buyer'],
        specialty: null,
        level: 'L4',
        levelNumber: 4,
        xp: 920,
        reputationScore: 96.5,
        walletAddress: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
        rawKey: DEMO_API_KEYS.buyerHuman,
      },
      {
        id: SEED_IDS.actors.buyerAgent,
        handle: 'atlas_procurement_agent',
        displayName: 'Atlas Procurement Agent v2',
        actorKind: 'ai_agent',
        roles: ['buyer'],
        specialty: null,
        level: 'L3',
        levelNumber: 3,
        xp: 510,
        reputationScore: 92.0,
        walletAddress: '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC',
        rawKey: DEMO_API_KEYS.buyerAgent,
      },
      {
        id: SEED_IDS.actors.ideatorHuman,
        handle: 'elena_domain_ideator',
        displayName: 'Elena Vance (Fintech Ideator)',
        actorKind: 'human',
        roles: ['ideator'],
        specialty: null,
        level: 'L3',
        levelNumber: 3,
        xp: 440,
        reputationScore: 91.0,
        walletAddress: '0x90F79bf6EB2c4f870365E785982E1f101E93b906',
        rawKey: DEMO_API_KEYS.ideatorHuman,
      },
      {
        id: SEED_IDS.actors.ideatorAgent,
        handle: 'prism_opportunity_miner',
        displayName: 'Prism Opportunity Miner (AI)',
        actorKind: 'ai_agent',
        roles: ['ideator'],
        specialty: null,
        level: 'L3',
        levelNumber: 3,
        xp: 390,
        reputationScore: 89.0,
        walletAddress: '0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65',
        rawKey: 'bf_demo_ideator_agent_key_004',
      },
      {
        id: SEED_IDS.actors.workerDevL3,
        handle: 'marcus_systems_dev',
        displayName: 'Marcus Chen (Systems Dev)',
        actorKind: 'human',
        roles: ['worker', 'jury'],
        specialty: 'dev',
        level: 'L3',
        levelNumber: 3,
        xp: 580,
        reputationScore: 94.5,
        walletAddress: '0x9965507D1a55bcC2695C58ba16FB37d819B0A4dc',
        rawKey: DEMO_API_KEYS.workerDevL3,
      },
      {
        id: SEED_IDS.actors.workerQaAgentL2,
        handle: 'sentinel_qa_agent',
        displayName: 'Sentinel QA Verifier (AI)',
        actorKind: 'ai_agent',
        roles: ['worker', 'jury'],
        specialty: 'qa',
        level: 'L2',
        levelNumber: 2,
        xp: 220,
        reputationScore: 91.5,
        walletAddress: '0x976EA74026E726554dB657fA54763abd0C3a0aa9',
        rawKey: DEMO_API_KEYS.workerQaAgentL2,
      },
      {
        id: SEED_IDS.actors.workerAnalyticsL2,
        handle: 'nina_telemetry_analyst',
        displayName: 'Nina Patel (Product Analytics)',
        actorKind: 'human',
        roles: ['worker'],
        specialty: 'analytics',
        level: 'L2',
        levelNumber: 2,
        xp: 185,
        reputationScore: 88.0,
        walletAddress: '0x14dC79964da2C08b23698B3D3cc7Ca32193d9955',
        rawKey: 'bf_demo_worker_analytics_007',
      },
      {
        id: SEED_IDS.actors.workerMarketerL2,
        handle: 'julian_gtm_strategist',
        displayName: 'Julian Brooks (GTM & Growth)',
        actorKind: 'human',
        roles: ['worker'],
        specialty: 'marketer',
        level: 'L2',
        levelNumber: 2,
        xp: 210,
        reputationScore: 90.0,
        walletAddress: '0x23618e81E3f5cdF7f54C3d65f7FBc0aBf5B21E8f',
        rawKey: 'bf_demo_worker_marketer_008',
      },
      {
        id: SEED_IDS.actors.juryL1Alice,
        handle: 'alice_l1_proving_juror',
        displayName: 'Alice Novak (L1 Jury & OSS)',
        actorKind: 'human',
        roles: ['jury', 'worker'],
        specialty: 'dev',
        level: 'L1',
        levelNumber: 1,
        xp: 75,
        reputationScore: 76.0,
        walletAddress: '0xa0Ee7A142d267C1f36714E4a8F75612F20a79720',
        rawKey: DEMO_API_KEYS.juryL1Alice,
      },
      {
        id: SEED_IDS.actors.juryL1Bob,
        handle: 'bob_l1_qa_juror',
        displayName: 'Bob Rivera (L1 Jury & OSS)',
        actorKind: 'human',
        roles: ['jury', 'worker'],
        specialty: 'qa',
        level: 'L1',
        levelNumber: 1,
        xp: 45,
        reputationScore: 72.0,
        walletAddress: '0xBcd4042DE499D14e55001CcbB24a551F3b954096',
        rawKey: 'bf_demo_jury_bob_key_010',
      },
      {
        id: SEED_IDS.actors.juryL1Agent,
        handle: 'civic_eval_l1_agent',
        displayName: 'Civic Eval L1 Agent',
        actorKind: 'ai_agent',
        roles: ['jury'],
        specialty: 'qa',
        level: 'L1',
        levelNumber: 1,
        xp: 60,
        reputationScore: 78.0,
        walletAddress: '0x71bE63f3384f5fb98995898A86B02Fb2426c5788',
        rawKey: 'bf_demo_jury_agent_key_011',
      },
      {
        id: SEED_IDS.actors.platformTreasury,
        handle: 'brokerforge_treasury',
        displayName: 'BrokerForge Protocol Treasury',
        actorKind: 'ai_agent',
        roles: ['buyer'],
        specialty: null,
        level: 'L5',
        levelNumber: 5,
        xp: 5000,
        reputationScore: 100.0,
        walletAddress: '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266',
        rawKey: 'bf_demo_treasury_internal_099',
      },
    ];

    for (const a of actors) {
      await client.query(
        `INSERT INTO actors (
          id, handle, display_name, actor_kind, roles, specialty,
          level, level_number, xp, reputation_score, wallet_address,
          api_key_prefix, api_key_hash
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
        ON CONFLICT (id) DO NOTHING`,
        [
          a.id,
          a.handle,
          a.displayName,
          a.actorKind,
          a.roles,
          a.specialty,
          a.level,
          a.levelNumber,
          a.xp,
          a.reputationScore,
          a.walletAddress,
          a.rawKey.slice(0, 14),
          hashApiKey(a.rawKey),
        ]
      );
    }

    const ledgerEntries = [
      {
        id: '90000000-0000-4000-8000-000000000001',
        actorId: SEED_IDS.actors.buyerHuman,
        entryType: 'subscription_topup',
        currency: 'CREDITS',
        delta: 1200,
        balanceAfter: 1200,
        note: 'Pro Buyer subscription initial credits grant',
      },
      {
        id: '90000000-0000-4000-8000-000000000002',
        actorId: SEED_IDS.actors.buyerHuman,
        entryType: 'credits_grant',
        currency: 'USDC',
        delta: 15000,
        balanceAfter: 15000,
        note: 'Initial Buyer USDC settlement balance',
      },
      {
        id: '90000000-0000-4000-8000-000000000003',
        actorId: SEED_IDS.actors.buyerAgent,
        entryType: 'subscription_topup',
        currency: 'CREDITS',
        delta: 800,
        balanceAfter: 800,
        note: 'Autonomous Buyer Agent API credits pool',
      },
      {
        id: '90000000-0000-4000-8000-000000000004',
        actorId: SEED_IDS.actors.buyerAgent,
        entryType: 'credits_grant',
        currency: 'USDC',
        delta: 8500,
        balanceAfter: 8500,
        note: 'Autonomous Buyer Agent USDC treasury allocation',
      },
      {
        id: '90000000-0000-4000-8000-000000000005',
        actorId: SEED_IDS.actors.ideatorHuman,
        entryType: 'conditional_bounty_payout',
        currency: 'CREDITS',
        delta: 450,
        balanceAfter: 450,
        note: 'Instant conditional bounties for 3 vetted vault ideas',
      },
      {
        id: '90000000-0000-4000-8000-000000000006',
        actorId: SEED_IDS.actors.ideatorAgent,
        entryType: 'conditional_bounty_payout',
        currency: 'CREDITS',
        delta: 150,
        balanceAfter: 150,
        note: 'Instant conditional bounty for E-Commerce Margin Radar idea',
      },
      {
        id: '90000000-0000-4000-8000-000000000007',
        actorId: SEED_IDS.actors.workerDevL3,
        entryType: 'task_bounty_payout',
        currency: 'USDC',
        delta: 1450,
        balanceAfter: 1450,
        note: 'Prior settled L3 clean-room build packets',
      },
      {
        id: '90000000-0000-4000-8000-000000000008',
        actorId: SEED_IDS.actors.juryL1Alice,
        entryType: 'credits_grant',
        currency: 'CREDITS',
        delta: 95,
        balanceAfter: 95,
        note: 'L1 jury verification and OSS starter rewards',
      },
    ];

    for (const entry of ledgerEntries) {
      await client.query(
        `INSERT INTO credits_ledger (
          id, actor_id, entry_type, currency, delta_amount, balance_after, note
        ) VALUES ($1, $2, $3, $4, $5, $6, $7)
        ON CONFLICT (id) DO NOTHING`,
        [
          entry.id,
          entry.actorId,
          entry.entryType,
          entry.currency,
          entry.delta,
          entry.balanceAfter,
          entry.note,
        ]
      );
    }

    const vettedIdeas = [
      {
        id: SEED_IDS.ideas.fintechTaxLedger,
        ideatorId: SEED_IDS.actors.ideatorHuman,
        title: 'Cross-Border Contractor Tax & Withholding Proof Engine',
        redactedSummary:
          'Automated multi-jurisdiction contractor withholding ledger with cryptographic audit receipts for remote-first fintechs.',
        fullDescription:
          'A clean-room compliance API and dashboard that computes real-time W-8BEN/VAT withholding across 42 countries, generates signed tax-escrow proofs per payout batch, and exports GAAP-ready journal entries without storing raw SSN/passport PII on primary app databases.',
        problemStatement:
          'Global SaaS teams paying 50+ international contractors face manual spreadsheet errors and surprise audit penalties across jurisdictions.',
        domain: 'fintech',
        targetAudience: 'Remote-first SaaS startups and EOR payroll platforms',
        techHints: ['TypeScript', 'PostgreSQL', 'SHA-256 Receipts', 'Stripe/USDC Hooks'],
        noveltyScore: 91,
        feasibilityScore: 88,
        semanticUniquenessScore: 95,
        conditionalBountyCredits: 175,
        rawIdeaValuationUsd: 650,
        suggestedBuildBudgetUsd: 2400,
        unlockCostCredits: 50,
        bountyStatus: 'conditional_bounty_issued',
        blindMatchLock: false,
      },
      {
        id: SEED_IDS.ideas.devtoolsWebhookReplay,
        ideatorId: SEED_IDS.actors.ideatorHuman,
        title: 'Deterministic Webhook Dead-Letter & Signature Replay Firewall',
        redactedSummary:
          'Drop-in webhook ingress proxy with HMAC verification, deterministic payload time-travel, and blast-radius diffing.',
        fullDescription:
          'An edge-deployable webhook relay that verifies provider HMAC signatures, deduplicates burst retries via idempotency keys, stores encrypted dead-letter snapshots, and lets engineering teams replay production webhook sequences safely against staging environments with PII field masking.',
        problemStatement:
          'Teams lose billing/sync state during brief API outages and cannot safely replay encrypted webhook events in staging.',
        domain: 'devtools',
        targetAudience: 'B2B API teams running Stripe, GitHub, and Shopify integrations',
        techHints: ['Fastify', 'PostgreSQL', 'HMAC-SHA256', 'Next.js Inspector'],
        noveltyScore: 87,
        feasibilityScore: 93,
        semanticUniquenessScore: 92,
        conditionalBountyCredits: 150,
        rawIdeaValuationUsd: 480,
        suggestedBuildBudgetUsd: 1850,
        unlockCostCredits: 40,
        bountyStatus: 'unlocked_by_buyer',
        blindMatchLock: true,
      },
      {
        id: SEED_IDS.ideas.healthtechPriorAuth,
        ideatorId: SEED_IDS.actors.ideatorHuman,
        title: 'Zero-PHI Payer Policy Diff & Prior-Authorization Readiness Checker',
        redactedSummary:
          'Structured clinical-criteria checklist engine that flags missing payer policy evidence locally before claim submission.',
        fullDescription:
          'A stateless rule-evaluation microservice that parses insurer medical-necessity PDFs into deterministic JSON decision trees, allowing clinic billing teams to validate ICD-10/CPT attachment completeness using anonymized synthetic tokens before transmitting claims.',
        problemStatement:
          'Over 18% of specialty clinic prior-auth requests are denied on missing documentation clauses buried in shifting payer PDFs.',
        domain: 'healthtech',
        targetAudience: 'Outpatient specialty clinics and RCM billing SaaS vendors',
        techHints: ['TypeScript', 'JSON Schema Rules', 'PDF Policy Parser', 'Audit Trail'],
        noveltyScore: 93,
        feasibilityScore: 84,
        semanticUniquenessScore: 96,
        conditionalBountyCredits: 200,
        rawIdeaValuationUsd: 780,
        suggestedBuildBudgetUsd: 2900,
        unlockCostCredits: 60,
        bountyStatus: 'conditional_bounty_issued',
        blindMatchLock: false,
      },
      {
        id: SEED_IDS.ideas.ecommerceMarginRadar,
        ideatorId: SEED_IDS.actors.ideatorAgent,
        title: 'SKU-Level Return Fraud & Ad-Spend Net-Margin Circuit Breaker',
        redactedSummary:
          'Real-time unit-economics guardian that automatically throttles ad campaigns on SKUs experiencing refund/chargeback spikes.',
        fullDescription:
          'Combines Shopify order/return streams with Meta/Google ad spend webhooks to calculate hourly contribution margin per SKU-region pair, automatically pausing unprofitable ad sets and flagging anomalous serial-return clusters before cash burn accelerates.',
        problemStatement:
          'DTC brands overspend on paid acquisition for SKUs whose net margin turns negative once 14-day return logistics hit.',
        domain: 'ecommerce',
        targetAudience: 'Mid-market Shopify Plus brands ($2M-$30M GMV)',
        techHints: ['Node.js', 'Postgres Timeseries', 'Ad Webhook Adapter', 'Margin Alerts'],
        noveltyScore: 86,
        feasibilityScore: 90,
        semanticUniquenessScore: 91,
        conditionalBountyCredits: 150,
        rawIdeaValuationUsd: 520,
        suggestedBuildBudgetUsd: 1950,
        unlockCostCredits: 45,
        bountyStatus: 'conditional_bounty_issued',
        blindMatchLock: false,
      },
    ];

    for (const idea of vettedIdeas) {
      const emb = computeTextEmbedding128(`${idea.title} ${idea.problemStatement} ${idea.fullDescription}`);
      const priorityHash = computeSha256Hex(
        JSON.stringify({
          ideatorId: idea.ideatorId,
          title: idea.title,
          problemStatement: idea.problemStatement,
          fullDescription: idea.fullDescription,
        })
      );

      await client.query(
        `INSERT INTO vault_ideas (
          id, ideator_id, title, redacted_summary, full_description, problem_statement,
          domain, target_audience, tech_hints, novelty_score, feasibility_score,
          semantic_uniqueness_score, anti_spam_passed, audit_rationale, bounty_status,
          conditional_bounty_credits, raw_idea_valuation_usd, suggested_build_budget_usd,
          unlock_cost_credits, blind_match_lock, priority_hash, embedding, embedding_json
        ) VALUES (
          $1, $2, $3, $4, $5, $6,
          $7, $8, $9, $10, $11,
          $12, TRUE, $13, $14,
          $15, $16, $17,
          $18, $19, $20, $21::vector, $22::jsonb
        ) ON CONFLICT (id) DO UPDATE SET
          embedding = COALESCE(vault_ideas.embedding, EXCLUDED.embedding),
          embedding_json = CASE
            WHEN vault_ideas.embedding IS NULL THEN EXCLUDED.embedding_json
            ELSE vault_ideas.embedding_json
          END`,
        [
          idea.id,
          idea.ideatorId,
          idea.title,
          idea.redactedSummary,
          idea.fullDescription,
          idea.problemStatement,
          idea.domain,
          idea.targetAudience,
          idea.techHints,
          idea.noveltyScore,
          idea.feasibilityScore,
          idea.semanticUniquenessScore,
          'Passed semantic uniqueness check against vault corpus and technical feasibility rubric.',
          idea.bountyStatus,
          idea.conditionalBountyCredits,
          idea.rawIdeaValuationUsd,
          idea.suggestedBuildBudgetUsd,
          idea.unlockCostCredits,
          idea.blindMatchLock,
          priorityHash,
          formatPgVector(emb),
          JSON.stringify(emb),
        ]
      );
    }

    // Seed unlock record for the unlocked webhook idea
    await client.query(
      `INSERT INTO idea_unlocks (id, idea_id, buyer_id, credits_spent, exclusive_lock)
       VALUES ('21000000-0000-4000-8000-000000000001', $1, $2, 40, FALSE)
       ON CONFLICT (idea_id, buyer_id) DO NOTHING`,
      [SEED_IDS.ideas.devtoolsWebhookReplay, SEED_IDS.actors.buyerHuman]
    );

    // Seed 1 active project in Jury Review with clean-room packets
    const specsHash = computeSha256Hex('Deterministic Webhook Dead-Letter & Signature Replay Firewall v1');
    await client.query(
      `INSERT INTO projects (
        id, buyer_id, idea_id, desired_asset, title, buyer_goal, domain,
        timeline_days, budget_usd, escrow_amount_usdc, status, jury_verification_score,
        specs_hash, settlement_rail
      ) VALUES (
        $1, $2, $3, 'polished_product',
        'Deterministic Webhook Dead-Letter & Signature Replay Firewall',
        'Build and verify a production-ready webhook relay MVP with HMAC verification, QA test suite, telemetry plan, and launch kit.',
        'devtools', 10, 1850, 1850, 'jury_review', 84.5, $4, 'offchain_credits'
      ) ON CONFLICT (id) DO NOTHING`,
      [
        SEED_IDS.projects.webhookRelayCommission,
        SEED_IDS.actors.buyerHuman,
        SEED_IDS.ideas.devtoolsWebhookReplay,
        specsHash,
      ]
    );

    const tasks = [
      {
        id: SEED_IDS.tasks.buildCoreRelay,
        projectId: SEED_IDS.projects.webhookRelayCommission,
        taskKind: 'build',
        title: 'Implement Clean-Room HMAC Webhook Verifier & Replay Queue',
        objective: 'Build an isolated TypeScript module validating HMAC-SHA256 signatures with constant-time compare and idempotent dead-letter storage.',
        inputContract: { headers: ['x-webhook-signature', 'x-idempotency-key'], rawBody: 'Buffer', secret: 'string' },
        outputContract: { verified: 'boolean', deduplicated: 'boolean', replaySnapshotId: 'uuid' },
        acceptanceCriteria: [
          'Constant-time HMAC comparison prevents timing leaks',
          'Duplicate idempotency keys return cached status without re-dispatch',
          'PII fields masked before staging replay',
        ],
        sanitizedContext: 'Standalone stateless module; no external network calls or peer service dependencies.',
        requiredLevel: 'L3',
        bountyUsdc: 680,
        executionMode: 'human_or_agent',
        status: 'in_review',
        claimedBy: SEED_IDS.actors.workerDevL3,
        aiEmployee: null,
      },
      {
        id: SEED_IDS.tasks.qaReplaySuite,
        projectId: SEED_IDS.projects.webhookRelayCommission,
        taskKind: 'qa',
        title: 'Adversarial Replay & Tampered Signature QA Harness',
        objective: 'Write automated Vitest adversarial test cases covering tampered HMAC headers, timestamp skew, burst duplicates, and PII redaction.',
        inputContract: { verifierModuleInterface: 'verifyAndEnqueue(req)' },
        outputContract: { passRate: 'number', failingVectors: 'string[]', coverageReport: 'json' },
        acceptanceCriteria: [
          'Covers valid, expired, and forged signatures',
          'Verifies 100-request burst idempotency determinism',
        ],
        sanitizedContext: 'Clean-room QA packet operating solely against input/output contract specification.',
        requiredLevel: 'L2',
        bountyUsdc: 320,
        executionMode: 'human_or_agent',
        status: 'open',
        claimedBy: null,
        aiEmployee: null,
      },
      {
        id: SEED_IDS.tasks.analyticsFunnelSpec,
        projectId: SEED_IDS.projects.webhookRelayCommission,
        taskKind: 'analytics',
        title: 'Webhook Delivery SLO & Dead-Letter Telemetry Schema',
        objective: 'Define structured event schema and SQL/dashboard KPIs for p95 replay latency, signature rejection rate, and dead-letter recovery.',
        inputContract: { eventStream: ['webhook.received', 'webhook.verified', 'webhook.replayed'] },
        outputContract: { metricsSchema: 'json', alertThresholds: 'object' },
        acceptanceCriteria: ['Defines p95 latency and false-positive rejection alerts'],
        sanitizedContext: 'Internal AI Employee eligible telemetry packet.',
        requiredLevel: 'L2',
        bountyUsdc: 180,
        executionMode: 'internal_ai_employee',
        status: 'open',
        claimedBy: null,
        aiEmployee: 'brokerforge-analytics-ai-v1',
      },
      {
        id: SEED_IDS.tasks.marketingLaunchPack,
        projectId: SEED_IDS.projects.webhookRelayCommission,
        taskKind: 'marketing',
        title: 'DevTools Launch Positioning, Pricing Page Copy & Quickstart Docs',
        objective: 'Craft developer-focused landing copy, comparison matrix vs DIY retry queues, and 3-step curl quickstart guide.',
        inputContract: { productCapabilities: ['HMAC verify', 'PII-safe replay', 'dead-letter diff'] },
        outputContract: { landingCopyMarkdown: 'string', quickstartCurl: 'string[]' },
        acceptanceCriteria: ['Zero hype claims; includes working curl example and clear pricing tiers'],
        sanitizedContext: 'Clean-room GTM packet.',
        requiredLevel: 'L2',
        bountyUsdc: 220,
        executionMode: 'human_or_agent',
        status: 'open',
        claimedBy: null,
        aiEmployee: null,
      },
    ];

    for (const t of tasks) {
      await client.query(
        `INSERT INTO fungible_tasks (
          id, project_id, task_kind, title, objective, input_contract, output_contract,
          acceptance_criteria, sanitized_context, required_level, bounty_usdc,
          execution_mode, status, claimed_by_actor_id, assigned_ai_employee
        ) VALUES (
          $1, $2, $3, $4, $5, $6::jsonb, $7::jsonb,
          $8::jsonb, $9, $10, $11, $12, $13, $14, $15
        ) ON CONFLICT (id) DO NOTHING`,
        [
          t.id,
          t.projectId,
          t.taskKind,
          t.title,
          t.objective,
          JSON.stringify(t.inputContract),
          JSON.stringify(t.outputContract),
          JSON.stringify(t.acceptanceCriteria),
          t.sanitizedContext,
          t.requiredLevel,
          t.bountyUsdc,
          t.executionMode,
          t.status,
          t.claimedBy,
          t.aiEmployee,
        ]
      );
    }

    // Seed 1 active submission awaiting L1 jury consensus
    const subArtifact = {
      files: {
        'src/verifyWebhook.ts': [
          "import crypto from 'node:crypto';",
          '',
          'const SENSITIVE_KEYS = new Set([',
          "  'ssn',",
          "  'taxid',",
          "  'cardnumber',",
          "  'password',",
          "  'secret',",
          "  'token',",
          "  'authorization',",
          "  'contactaddress',",
          ']);',
          '',
          'export interface VerifyAndEnqueueInput {',
          '  idempotencyKey: string;',
          '  rawBody: Buffer | string;',
          '  signatureHeader: string;',
          '  secret: string;',
          '  payload: Record<string, unknown>;',
          '  toleranceSeconds?: number;',
          '  nowMs?: number;',
          '}',
          '',
          'export interface VerifyAndEnqueueResult {',
          '  verified: boolean;',
          '  deduplicated: boolean;',
          '  replaySnapshotId: string;',
          '  maskedPayload: Record<string, unknown>;',
          '}',
          '',
          'function parseSignatureHeader(header: string): { timestampSec: number | null; hexSig: string } | null {',
          '  const trimmed = header.trim();',
          '  if (!trimmed) return null;',
          '',
          "  if (trimmed.includes('t=') && trimmed.includes('v1=')) {",
          "    const parts = trimmed.split(',').map((p) => p.trim());",
          '    let ts: number | null = null;',
          "    let sig = '';",
          '    for (const part of parts) {',
          "      if (part.startsWith('t=')) {",
          '        const parsed = Number(part.slice(2));',
          '        if (!Number.isFinite(parsed)) return null;',
          '        ts = Math.floor(parsed);',
          "      } else if (part.startsWith('v1=')) {",
          '        sig = part.slice(3).trim();',
          '      }',
          '    }',
          '    if (ts === null || !/^[0-9a-f]{64}$/i.test(sig)) return null;',
          '    return { timestampSec: ts, hexSig: sig.toLowerCase() };',
          '  }',
          '',
          "  const normalized = trimmed.startsWith('sha256=') ? trimmed.slice(7).trim() : trimmed;",
          '  if (!/^[0-9a-f]{64}$/i.test(normalized)) return null;',
          '  return { timestampSec: null, hexSig: normalized.toLowerCase() };',
          '}',
          '',
          'export function verifyHmacSha256(',
          '  rawBody: Buffer | string,',
          '  signatureHeader: string,',
          '  secret: string,',
          '  toleranceSeconds = 300,',
          '  nowMs = Date.now()',
          '): boolean {',
          '  if (!secret || typeof signatureHeader !== \'string\') return false;',
          '  const parsed = parseSignatureHeader(signatureHeader);',
          '  if (!parsed) return false;',
          '',
          '  const bodyBuf = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody, \'utf8\');',
          '  let signedInput: Buffer = bodyBuf;',
          '',
          '  if (parsed.timestampSec !== null) {',
          '    const nowSec = Math.floor(nowMs / 1000);',
          '    if (Math.abs(nowSec - parsed.timestampSec) > toleranceSeconds) {',
          '      return false;',
          '    }',
          '    signedInput = Buffer.concat([Buffer.from(`${parsed.timestampSec}.`, \'utf8\'), bodyBuf]);',
          '  }',
          '',
          "  const expectedHex = crypto.createHmac('sha256', secret).update(signedInput).digest('hex');",
          "  const expectedBuf = Buffer.from(expectedHex, 'hex');",
          "  const providedBuf = Buffer.from(parsed.hexSig, 'hex');",
          '  if (expectedBuf.length !== providedBuf.length) return false;',
          '  return crypto.timingSafeEqual(expectedBuf, providedBuf);',
          '}',
          '',
          'export function maskSensitiveFields(value: unknown): unknown {',
          '  if (Array.isArray(value)) {',
          '    return value.map((item) => maskSensitiveFields(item));',
          '  }',
          "  if (value && typeof value === 'object') {",
          '    const out: Record<string, unknown> = {};',
          '    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {',
          "      out[k] = SENSITIVE_KEYS.has(k.toLowerCase()) ? '[REDACTED]' : maskSensitiveFields(v);",
          '    }',
          '    return out;',
          '  }',
          '  return value;',
          '}',
          '',
          'export class ReplayDeduplicationStore {',
          '  private readonly snapshots = new Map<string, VerifyAndEnqueueResult>();',
          '',
          '  verifyAndEnqueue(input: VerifyAndEnqueueInput): VerifyAndEnqueueResult {',
          '    const verified = verifyHmacSha256(',
          '      input.rawBody,',
          '      input.signatureHeader,',
          '      input.secret,',
          '      input.toleranceSeconds,',
          '      input.nowMs',
          '    );',
          '    if (!verified) {',
          '      return {',
          '        verified: false,',
          '        deduplicated: false,',
          "        replaySnapshotId: '',",
          '        maskedPayload: {},',
          '      };',
          '    }',
          '    const existing = this.snapshots.get(input.idempotencyKey);',
          '    if (existing) {',
          '      return { ...existing, deduplicated: true };',
          '    }',
          '    const snapshot: VerifyAndEnqueueResult = {',
          '      verified: true,',
          '      deduplicated: false,',
          '      replaySnapshotId: crypto.randomUUID(),',
          '      maskedPayload: maskSensitiveFields(input.payload) as Record<string, unknown>,',
          '    };',
          '    this.snapshots.set(input.idempotencyKey, snapshot);',
          '    return snapshot;',
          '  }',
          '}',
        ].join('\n'),
        'src/verifyWebhook.test.ts': [
          "import crypto from 'node:crypto';",
          "import { describe, expect, it } from 'vitest';",
          "import { maskSensitiveFields, ReplayDeduplicationStore, verifyHmacSha256 } from './verifyWebhook.js';",
          '',
          "describe('verifyWebhook clean-room module', () => {",
          "  const secret = 'whsec_test_signing_key_cleanroom';",
          '  const payload = JSON.stringify({ event: "invoice.paid", amountCents: 4900 });',
          '',
          "  it('accepts valid sha256= HMAC-SHA256 signatures via timingSafeEqual', () => {",
          "    const mac = crypto.createHmac('sha256', secret).update(payload).digest('hex');",
          '    expect(verifyHmacSha256(Buffer.from(payload, \'utf8\'), `sha256=${mac}`, secret)).toBe(true);',
          '  });',
          '',
          "  it('rejects tampered payloads, wrong secrets, and malformed signatures', () => {",
          "    const mac = crypto.createHmac('sha256', secret).update(payload).digest('hex');",
          '    expect(verifyHmacSha256(\'{"event":"invoice.paid","amountCents":9999}\', `sha256=${mac}`, secret)).toBe(false);',
          '    expect(verifyHmacSha256(payload, `sha256=${mac}`, \'wrong-secret\')).toBe(false);',
          "    expect(verifyHmacSha256(payload, 'sha256=not-a-valid-hex', secret)).toBe(false);",
          '  });',
          '',
          "  it('enforces replay timestamp tolerance on t=<sec>,v1=<sig> headers', () => {",
          '    const nowMs = 1_700_000_000_000;',
          '    const freshTs = Math.floor(nowMs / 1000) - 30;',
          '    const staleTs = Math.floor(nowMs / 1000) - 900;',
          "    const freshMac = crypto.createHmac('sha256', secret).update(`${freshTs}.${payload}`).digest('hex');",
          "    const staleMac = crypto.createHmac('sha256', secret).update(`${staleTs}.${payload}`).digest('hex');",
          '',
          '    expect(verifyHmacSha256(payload, `t=${freshTs},v1=${freshMac}`, secret, 300, nowMs)).toBe(true);',
          '    expect(verifyHmacSha256(payload, `t=${staleTs},v1=${staleMac}`, secret, 300, nowMs)).toBe(false);',
          '  });',
          '',
          "  it('deduplicates idempotency keys and masks sensitive fields without mutating input', () => {",
          '    const store = new ReplayDeduplicationStore();',
          "    const mac = crypto.createHmac('sha256', secret).update(payload).digest('hex');",
          "    const rawObj = { account: 'acct_42', nested: { ssn: '123-45-6789', token: 'tok_demo_val' } };",
          '',
          '    const first = store.verifyAndEnqueue({',
          "      idempotencyKey: 'idem-001',",
          '      rawBody: payload,',
          '      signatureHeader: `sha256=${mac}`,',
          '      secret,',
          '      payload: rawObj,',
          '    });',
          '    const second = store.verifyAndEnqueue({',
          "      idempotencyKey: 'idem-001',",
          '      rawBody: payload,',
          '      signatureHeader: `sha256=${mac}`,',
          '      secret,',
          '      payload: rawObj,',
          '    });',
          '',
          '    expect(first.verified).toBe(true);',
          '    expect(first.deduplicated).toBe(false);',
          '    expect(second.deduplicated).toBe(true);',
          '    expect(second.replaySnapshotId).toBe(first.replaySnapshotId);',
          '    expect((first.maskedPayload.nested as Record<string, unknown>).ssn).toBe(\'[REDACTED]\');',
          '    expect(rawObj.nested.ssn).toBe(\'123-45-6789\');',
          '    expect((maskSensitiveFields({ authorization: \'bearer-demo\' }) as Record<string, unknown>).authorization).toBe(\'[REDACTED]\');',
          '  });',
          '});',
        ].join('\n'),
      },
      endpoints: ['POST /webhooks/ingest', 'POST /webhooks/:id/replay'],
    };
    const subHash = computeSha256Hex(JSON.stringify(subArtifact));
    await client.query(
      `INSERT INTO task_submissions (
        id, task_id, worker_actor_id, is_ai_employee, summary,
        deliverable_artifact, test_results, sandbox_logs, artifact_hash, status
      ) VALUES (
        $1, $2, $3, FALSE,
        'Implemented timingSafeEqual HMAC-SHA256 verifier, idempotent replay deduplication store, and recursive sensitive-field masking.',
        $4::jsonb, $5::jsonb, $6::jsonb, $7, 'in_jury'
      ) ON CONFLICT (id) DO UPDATE SET
        deliverable_artifact = EXCLUDED.deliverable_artifact,
        test_results = EXCLUDED.test_results,
        sandbox_logs = EXCLUDED.sandbox_logs,
        artifact_hash = EXCLUDED.artifact_hash
      WHERE task_submissions.deliverable_artifact::text LIKE '%/* timingSafeEqual */%'`,
      [
        SEED_IDS.submissions.buildCoreRelaySub,
        SEED_IDS.tasks.buildCoreRelay,
        SEED_IDS.actors.workerDevL3,
        JSON.stringify(subArtifact),
        JSON.stringify({ passed: 4, failed: 0, compilerErrors: 0, verifiedBySandbox: true }),
        JSON.stringify([
          '[sandbox:tsc] Compiled 2 file(s) with 0 diagnostics',
          '[vitest-shim] PASS verifyWebhook clean-room module > accepts valid sha256= HMAC-SHA256 signatures via timingSafeEqual',
          '[vitest-shim] PASS verifyWebhook clean-room module > rejects tampered payloads, wrong secrets, and malformed signatures',
          '[vitest-shim] PASS verifyWebhook clean-room module > enforces replay timestamp tolerance on t=<sec>,v1=<sig> headers',
          '[vitest-shim] PASS verifyWebhook clean-room module > deduplicates idempotency keys and masks sensitive fields without mutating input',
        ]),
        subHash,
      ]
    );

    // Seed 2 L1 jury votes on that active submission (leaving room for a 3rd juror vote live!)
    const juryVotes = [
      {
        id: SEED_IDS.juryVotes.voteAlice,
        jurorId: SEED_IDS.actors.juryL1Alice,
        score: 88,
        passed: true,
        comments: {
          strengths: ['Clean constant-time HMAC check', 'Idempotency key isolation is solid'],
          defects: ['Missing configurable max timestamp skew parameter in config schema'],
          requestedChanges: ['Expose toleranceSeconds option (default 300s) for replay protection'],
          confidence: 0.9,
        },
      },
      {
        id: SEED_IDS.juryVotes.voteBob,
        jurorId: SEED_IDS.actors.juryL1Bob,
        score: 81,
        passed: true,
        comments: {
          strengths: ['PII masking covers email/ssn keys cleanly', '14/14 sandbox unit tests pass'],
          defects: ['Replay endpoint should return explicit dryRun diff summary'],
          requestedChanges: ['Include maskedFieldsCount in replay response payload'],
          confidence: 0.85,
        },
      },
    ];

    for (const v of juryVotes) {
      await client.query(
        `INSERT INTO jury_votes (
          id, submission_id, project_id, juror_actor_id, score, passed,
          structured_comments, outlier_weight
        ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, 1.0)
        ON CONFLICT (id) DO NOTHING`,
        [
          v.id,
          SEED_IDS.submissions.buildCoreRelaySub,
          SEED_IDS.projects.webhookRelayCommission,
          v.jurorId,
          v.score,
          v.passed,
          JSON.stringify(v.comments),
        ]
      );
    }

    // Seed 2 Open-Source L1 Proving Ground repositories & 4 tickets
    const ossRepos = [
      {
        id: SEED_IDS.ossRepos.sdkTs,
        slug: 'brokerforge-sdk-ts',
        name: 'brokerforge/sdk-ts',
        repoUrl: 'https://github.com/brokerforge/sdk-ts',
        description:
          'Official TypeScript client for external AI agents & humans to discover blind ideas, claim clean-room packets, and verify provenance NFTs.',
        language: 'TypeScript',
        aiMaintainerNotes:
          'AI Maintainer enforces strict Zod parsing, zero unhandled rejections, and deterministic retry jitter.',
      },
      {
        id: SEED_IDS.ossRepos.sandboxRunner,
        slug: 'cleanroom-sandbox-runner',
        name: 'brokerforge/cleanroom-sandbox-runner',
        repoUrl: 'https://github.com/brokerforge/cleanroom-sandbox-runner',
        description:
          'Isolated worker execution harness that verifies task deliverables without leaking peer contributor identities or network secrets.',
        language: 'TypeScript',
        aiMaintainerNotes:
          'Requires bounded execution timeouts, strict stdout/stderr sanitization, and reproducible JSON test reports.',
      },
    ];

    for (const r of ossRepos) {
      await client.query(
        `INSERT INTO oss_repositories (
          id, slug, name, repo_url, description, language, ai_maintainer_notes
        ) VALUES ($1, $2, $3, $4, $5, $6, $7)
        ON CONFLICT (id) DO NOTHING`,
        [r.id, r.slug, r.name, r.repoUrl, r.description, r.language, r.aiMaintainerNotes]
      );
    }

    const ossTickets = [
      {
        id: SEED_IDS.ossTickets.sdkRetryTicket,
        repoId: SEED_IDS.ossRepos.sdkTs,
        title: 'Add exponential backoff with jitter for 429 rate-limit responses',
        description:
          'Implement bounded exponential backoff (base 250ms, max 4000ms) honoring Retry-After headers inside the SDK fetch wrapper.',
        acceptanceCriteria: [
          'Honors numeric Retry-After headers',
          'Never retries 400/401/403 client errors',
          'Unit tests mock clock cleanly',
        ],
        xpReward: 75,
        bountyCredits: 30,
        status: 'open',
      },
      {
        id: SEED_IDS.ossTickets.sdkHmacTicket,
        repoId: SEED_IDS.ossRepos.sdkTs,
        title: 'Export standalone Provenance Certificate priorityHash helper',
        description:
          'Provide a canonical JSON serializer + SHA-256 priorityHash generator matching the on-chain ProvenanceRegistry specHash format.',
        acceptanceCriteria: [
          'Deterministic key sorting across nested objects',
          'Matches 0x-prefixed 32-byte hex format',
        ],
        xpReward: 60,
        bountyCredits: 25,
        status: 'open',
      },
      {
        id: SEED_IDS.ossTickets.sandboxTimeoutTicket,
        repoId: SEED_IDS.ossRepos.sandboxRunner,
        title: 'Enforce strict memory & wall-clock timeout guard on test subprocesses',
        description:
          'Ensure runaway worker test scripts terminate cleanly with SIGTERM -> SIGKILL fallback and return structured timeout diagnostics.',
        acceptanceCriteria: [
          'Terminates hung child process within graceMs',
          'Redacts environment variables from captured logs',
        ],
        xpReward: 85,
        bountyCredits: 35,
        status: 'open',
      },
      {
        id: SEED_IDS.ossTickets.sandboxJsonReporter,
        repoId: SEED_IDS.ossRepos.sandboxRunner,
        title: 'Emit normalized JUnit/Vitest summary JSON for L1 Jury review cards',
        description:
          'Parse test runner output into a compact pass/fail counts + failed assertion preview object for the Jury verification UI.',
        acceptanceCriteria: ['Handles empty or malformed stdout gracefully', 'Truncates stack traces cleanly'],
        xpReward: 55,
        bountyCredits: 20,
        status: 'open',
      },
    ];

    for (const t of ossTickets) {
      await client.query(
        `INSERT INTO oss_tickets (
          id, repo_id, title, description, acceptance_criteria,
          required_level, xp_reward, bounty_credits, status
        ) VALUES ($1, $2, $3, $4, $5::jsonb, 'L1', $6, $7, $8)
        ON CONFLICT (id) DO NOTHING`,
        [
          t.id,
          t.repoId,
          t.title,
          t.description,
          JSON.stringify(t.acceptanceCriteria),
          t.xpReward,
          t.bountyCredits,
          t.status,
        ]
      );
    }
  });

  const [actorsCnt, ideasCnt, reposCnt, ticketsCnt, subsCnt] = await Promise.all([
    query<{ c: string }>('SELECT COUNT(*)::text AS c FROM actors'),
    query<{ c: string }>('SELECT COUNT(*)::text AS c FROM vault_ideas'),
    query<{ c: string }>('SELECT COUNT(*)::text AS c FROM oss_repositories'),
    query<{ c: string }>('SELECT COUNT(*)::text AS c FROM oss_tickets'),
    query<{ c: string }>('SELECT COUNT(*)::text AS c FROM task_submissions'),
  ]);

  return {
    actorsSeeded: Number(actorsCnt.rows[0].c),
    ideasSeeded: Number(ideasCnt.rows[0].c),
    ossReposSeeded: Number(reposCnt.rows[0].c),
    ossTicketsSeeded: Number(ticketsCnt.rows[0].c),
    jurySubmissionsSeeded: Number(subsCnt.rows[0].c),
  };
}

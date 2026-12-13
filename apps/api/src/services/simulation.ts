import crypto from 'node:crypto';
import {
  CleanRoomTaskPacket,
  E2ESimulationEvent,
  E2ESimulationEventSchema,
  ProvenanceCertificate,
} from '@brokerforge/shared';
import { DEMO_API_KEYS, SEED_IDS, computeTextEmbedding64, ideasRepo } from '@brokerforge/db';

export interface HttpResponseLike {
  statusCode: number;
  body: Record<string, unknown>;
}

export type HttpExecutor = (
  method: 'GET' | 'POST',
  url: string,
  options?: {
    headers?: Record<string, string>;
    body?: unknown;
  }
) => Promise<HttpResponseLike>;

export interface E2ESimulationOptions {
  executeHttp: HttpExecutor;
  onEvent?: (event: E2ESimulationEvent) => void;
  domain?: string;
  budgetUsd?: number;
  forceOffchain?: boolean;
}

export interface E2ESimulationResult {
  events: E2ESimulationEvent[];
  summary: {
    passed: boolean;
    durationMs: number;
    rail: string;
    ideaId: string;
    projectId: string;
    taskCount: number;
    aiEmployeeTasksExecuted: number;
    externalWorkerTasksCompleted: number;
    juryVotesCast: number;
    onChainTokenId: string | null;
    lockTxHash: string;
    releaseTxHash: string;
    mintTxHash: string;
  };
  artifacts: {
    ideatorActorId: string;
    buyerActorId: string;
    ideaId: string;
    projectId: string;
    taskIds: string[];
    submissionIds: string[];
    provenance: ProvenanceCertificate;
    txHashes: {
      lockTxHash: string;
      releaseTxHash: string;
      mintTxHash: string;
    };
  };
}

let simulationCounter = 0;

interface SimConcept {
  domain: string;
  topic: string;
  problem: string;
  description: string;
  audience: string;
  techHints: string[];
}

const DOMAIN_THEMES_POOL: Record<string, Array<Omit<SimConcept, 'domain'>>> = {
  fintech: [
    {
      topic: 'Multi-Rail Treasury Sweep & Liquidity Reconciliation Engine',
      problem:
        'B2B SaaS CFO teams manually reconcile ACH, wire, and USDC settlement batches across fragmented bank portals with multi-day error drift.',
      description:
        'Builds a deterministic treasury ledger microservice that ingests bank webhook feeds and on-chain USDC transfers, computes zero-trust double-entry matches, flags unmatched suspense lines, and emits signed daily close proofs.',
      audience: 'Series A-C fintech controllers and multi-entity treasury teams',
      techHints: ['TypeScript', 'PostgreSQL', 'USDC Hooks', 'Merkle Audit Proofs'],
    },
    {
      topic: 'Programmable Chargeback Evidence & Dispute Arbitrage Router',
      problem:
        'High-volume payment facilitators lose valid cardholder disputes because order telemetry, KYC logs, and delivery timestamps sit disconnected across billing silos.',
      description:
        'Assembles cryptographically signed dispute packets at checkout and fulfillment, scores issuer win-probability before submission, and automates evidence-bundle transmission to card-network gateways.',
      audience: 'Marketplace payment operations and risk engineering teams',
      techHints: ['Node.js', 'Card Network Webhooks', 'SHA-256 Attestation', 'Redis'],
    },
    {
      topic: 'Syndicated Invoice Factoring & UCC-1 Lien Deduplication Mesh',
      problem:
        'Working-capital lenders accidentally finance the same commercial receivables twice across factoring desks due to unlinked ERP invoice exports.',
      description:
        'Fingerprints line-item invoice hashes against a blinded zero-knowledge lien registry before underwriting, blocks double-pledged collateral automatically, and settles fractional lender payouts on schedule.',
      audience: 'B2B supply-chain credit funds and receivables factoring platforms',
      techHints: ['Fastify', 'Zero-Knowledge Hashes', 'ERP Connectors', 'PostgreSQL'],
    },
    {
      topic: 'Real-Time Margin Call & Collateral Haircut Stress Simulator',
      problem:
        'Institutional prime brokers rely on stale end-of-day spreadsheets that fail to catch correlated stablecoin depeg liquidation cascades.',
      description:
        'Streams orderbook depth and oracle feeds into a Monte Carlo collateral engine that computes intraday VaR haircuts, triggers automated rebalance alerts, and archives verifiable risk snapshots.',
      audience: 'Digital-asset prime desks and institutional treasury risk officers',
      techHints: ['TypeScript', 'Time-Series SQL', 'Monte Carlo Engine', 'EVM Oracles'],
    },
    {
      topic: 'Automated Municipal Bond Covenant & Debt-Service Reserve Monitor',
      problem:
        'Public-finance trustees track coverage ratios and sinking-fund covenant breaches through quarterly PDF filings months after liquidity deteriorates.',
      description:
        'Parses municipal revenue trustee feeds into deterministic covenant state machines, projects DSCR shortfall windows 90 days ahead, and dispatches auditable bondholder compliance notices.',
      audience: 'Fixed-income asset managers and municipal bond trustee analysts',
      techHints: ['Node.js', 'Covenant State Machine', 'PGVector', 'PDF Extractor'],
    },
  ],
  devtools: [
    {
      topic: 'Zero-Trust Ephemeral Secret Broker & Audit Gateway',
      problem:
        'CI pipelines and autonomous coding agents routinely receive over-scoped static API tokens with zero per-invocation lease expiry or cryptographic attribution.',
      description:
        'Provides short-lived capability tokens minted per sandbox run, enforces egress domain allowlists at the HTTP proxy layer, and produces tamper-evident JSONL invocation logs for SOC2 engineering audits.',
      audience: 'Platform engineering teams running autonomous CI and AI agent fleets',
      techHints: ['Fastify', 'HMAC-SHA256', 'Capability Tokens', 'Audit Log'],
    },
    {
      topic: 'Deterministic Migration Dry-Run & Lock-Contention Profiler',
      problem:
        'Schema migrations that pass staging silently acquire exclusive table locks in production Postgres clusters, causing checkout outages during peak traffic.',
      description:
        'Replays production query-shape statistics against an ephemeral shadow fork, detects unsafe ACCESS EXCLUSIVE lock queues before deploy, and generates online expand-contract DDL patches.',
      audience: 'Backend database reliability engineers and SaaS infra squads',
      techHints: ['PostgreSQL', 'AST Parser', 'Lock Graph Analyzer', 'GitHub Actions'],
    },
    {
      topic: 'Flaky Integration Trace Differ & Replay Capsule CLI',
      problem:
        'Distributed microservice tests fail intermittently in CI due to nondeterministic clock skew, async race ordering, and opaque third-party sandbox responses.',
      description:
        'Captures deterministic HTTP/SQL/timer boundary recordings on failure into compact portable replay capsules, allowing engineers to step through exact failure timings locally offline.',
      audience: 'Distributed systems teams maintaining polyglot CI pipelines',
      techHints: ['TypeScript', 'Deterministic Replay', 'OpenTelemetry', 'CLI'],
    },
    {
      topic: 'GraphQL & gRPC Breaking-Contract Shadow Traffic Simulator',
      problem:
        'Schema linters miss runtime serialization regressions where mobile clients depend on undocumented nullable fields or enum ordering.',
      description:
        'Mirrors sampled read traffic across candidate protobuf/GraphQL resolvers in an isolated shadow cluster and diffs wire payloads byte-for-byte before canary rollout.',
      audience: 'API gateway owners and mobile platform infrastructure teams',
      techHints: ['gRPC', 'Protobuf AST', 'Shadow Proxy', 'Diff Engine'],
    },
  ],
  supplychain: [
    {
      topic: 'Cold-Chain Telemetry Anomaly & Customs SLA Escrow Guard',
      problem:
        'Pharmaceutical 3PL shipments lose cold-chain compliance silently in transit while disputes over carrier temperature SLA breaches stall invoice settlement for weeks.',
      description:
        'Streams IoT thermal sensor batches into an edge-verifiable excursion detector that computes degree-minute threshold breaches, generates immutable inspection packets, and automates carrier SLA escrow adjustments.',
      audience: 'Biopharma logistics coordinators and cold-chain 3PL operators',
      techHints: ['Node.js', 'Timeseries SQL', 'Ed25519 Receipts', 'SLA Engine'],
    },
    {
      topic: 'Port Demurrage Predictor & Container Dwell Rerouting Console',
      problem:
        'Freight forwarders accumulate surprise detention and demurrage penalties because terminal appointment slots, customs holds, and drayage capacity sit uncoordinated.',
      description:
        'Ingests AIS vessel ETAs, terminal gate wait metrics, and customs release events to compute dwell risk scores and trigger automated drayage slot rebooking before free-time expiration.',
      audience: 'Mid-market ocean freight forwarders and enterprise import planners',
      techHints: ['TypeScript', 'AIS Telemetry', 'Dispatch Optimizer', 'Webhooks'],
    },
  ],
};

const SYNTH_SUBJECTS = [
  'Carbon Credit Registry',
  'GPU Cluster Quota Exchange',
  'Clinical Trial Consent Ledger',
  'Solar Microgrid Net-Metering',
  'Maritime Bunker Fuel Hedging',
  'SaaS Usage Metering Firewall',
  'Freight Bill Audit Arbitrator',
  'Insurance Subrogation Tracker',
  'Biotech Reagent Custody Vault',
  'Telecom Roaming Settlement Hub',
];

const SYNTH_MECHANISMS = [
  'via zero-knowledge state commitments',
  'using streaming anomaly classifiers',
  'with cryptographic Merkle proof bundles',
  'backed by deterministic double-entry escrow',
  'through automated regulatory rule ASTs',
  'via real-time shadow-fork simulation',
];

const ANGLE_MODIFIERS = [
  'with zero-knowledge tenant isolation',
  'featuring deterministic replay verification',
  'backed by multi-region failover consensus',
  'with automated regulator export packaging',
  'using hardware-attested signature chains',
  'supporting air-gapped enterprise deployment',
];

async function buildDistinctSimConcept(requestedDomainRaw: string | undefined, nonce: string): Promise<SimConcept> {
  simulationCounter += 1;
  const normalized = requestedDomainRaw?.trim().toLowerCase() || '';
  const allDomains = Object.keys(DOMAIN_THEMES_POOL);
  const poolKey =
    normalized && DOMAIN_THEMES_POOL[normalized]
      ? normalized
      : allDomains[(simulationCounter + Math.floor(Math.random() * allDomains.length)) % allDomains.length];
  const variants = DOMAIN_THEMES_POOL[poolKey];
  const domain = requestedDomainRaw?.trim() || poolKey;

  const candidates: SimConcept[] = [];
  for (let i = 0; i < variants.length; i++) {
    const picked = variants[(simulationCounter - 1 + i) % variants.length];
    const modifier = ANGLE_MODIFIERS[(simulationCounter + i - 1) % ANGLE_MODIFIERS.length];
    candidates.push({
      domain,
      topic: `${picked.topic} (${modifier}, build ${nonce})`,
      problem: `${picked.problem} Cohort scenario #${simulationCounter}-${nonce} focuses on verifiable auditability ${modifier}.`,
      description: `${picked.description} Iteration ${simulationCounter}-${nonce} delivers modular isolation ${modifier}, strict schema contracts, and reproducible test fixtures.`,
      audience: `${picked.audience} (segment ${simulationCounter})`,
      techHints: [...picked.techHints, `Batch-${nonce}`],
    });
  }

  // Fallback synthetic orthogonal concepts in case all static templates in this domain are already vaulted
  for (let j = 0; j < 4; j++) {
    const subj = SYNTH_SUBJECTS[(simulationCounter + j + crypto.randomInt(0, SYNTH_SUBJECTS.length)) % SYNTH_SUBJECTS.length];
    const mech = SYNTH_MECHANISMS[(simulationCounter + j + crypto.randomInt(0, SYNTH_MECHANISMS.length)) % SYNTH_MECHANISMS.length];
    candidates.push({
      domain,
      topic: `${subj} Reconciliation & SLA Engine ${nonce}-${j}`,
      problem: `${subj} operators lose margin from fragmented counterparty records, unverified handoffs, and slow manual dispute resolution in ${domain}.`,
      description: `Implements a clean-room ${subj} orchestration plane ${mech}, exposing verifiable audit logs, bounded SLA timers, and automated settlement workflows for ${domain} workflows (${nonce}).`,
      audience: `Enterprise ${domain} engineering and operations leaders (${subj})`,
      techHints: ['TypeScript', 'PostgreSQL', 'Cryptographic Proofs', subj.split(' ')[0]],
    });
  }

  // Pick candidate with minimum semantic similarity against existing vaulted ideas
  let bestCandidate = candidates[0];
  let bestMaxSim = Infinity;
  for (const cand of candidates) {
    const text = `${cand.topic} ${cand.problem} ${cand.description}`;
    const emb = computeTextEmbedding64(text);
    const similar = await ideasRepo.findSimilarByEmbedding(emb, 1);
    const topSim = similar[0]?.similarity ?? 0;
    if (topSim < bestMaxSim) {
      bestMaxSim = topSim;
      bestCandidate = cand;
    }
    if (topSim < 0.42) {
      return cand;
    }
  }
  return bestCandidate;
}

function assertOk(res: HttpResponseLike, label: string): Record<string, unknown> {
  if (res.statusCode < 200 || res.statusCode >= 300) {
    throw new Error(`${label} failed with HTTP ${res.statusCode}: ${JSON.stringify(res.body)}`);
  }
  return res.body;
}

export async function runE2ESimulation(
  options: E2ESimulationOptions
): Promise<E2ESimulationResult> {
  const startedAt = Date.now();
  const events: E2ESimulationEvent[] = [];
  let stepCounter = 0;

  const pushEvent = (
    stage: string,
    status: 'started' | 'completed' | 'failed',
    message: string,
    data?: Record<string, unknown>
  ): void => {
    stepCounter += 1;
    const evt = E2ESimulationEventSchema.parse({
      step: stepCounter,
      stage,
      status,
      message,
      ...(data ? { data } : {}),
      timestamp: new Date().toISOString(),
    });
    events.push(evt);
    options.onEvent?.(evt);
  };

  const nonce = crypto.randomBytes(3).toString('hex');
  const baseTheme = await buildDistinctSimConcept(options.domain, nonce);
  const domain = baseTheme.domain;
  const budgetUsd = options.budgetUsd ?? 1600;

  // Step 1: External Ideator Agent registers & submits novel idea -> instant conditional bounty
  pushEvent('ideator_submit', 'started', 'Registering Ideator Agent and submitting novel idea...');
  const ideatorReg = assertOk(
    await options.executeHttp('POST', '/api/actors/register', {
      body: {
        handle: `sim_ideator_${nonce}`,
        displayName: `Sim Ideator Agent (${nonce})`,
        actorKind: 'ai_agent',
        roles: ['ideator'],
      },
    }),
    'Register Ideator Agent'
  );
  const ideatorActor = ideatorReg.actor as { id: string; handle: string };
  const ideatorKey = String(ideatorReg.apiKey);

  const ideaRes = assertOk(
    await options.executeHttp('POST', '/api/ideas', {
      headers: { 'x-api-key': ideatorKey },
      body: {
        ideatorId: ideatorActor.id,
        title: `${baseTheme.topic} [${nonce}]`,
        problemStatement: `${baseTheme.problem} (Reference architecture batch ${nonce})`,
        fullDescription: `${baseTheme.description} Includes deterministic contract schema ${nonce}, automated verification harness, and clean-room micro-service boundaries.`,
        domain,
        targetAudience: baseTheme.audience,
        techHints: baseTheme.techHints,
      },
    }),
    'Ideator Submit Idea'
  );
  const idea = ideaRes.idea as { id: string; bountyStatus: string; title: string };
  const audit = ideaRes.audit as {
    noveltyScore: number;
    feasibilityScore: number;
    semanticUniquenessScore: number;
    conditionalBountyCredits: number;
    providerUsed: string;
  };
  if (idea.bountyStatus !== 'conditional_bounty_issued') {
    throw new Error(`Expected conditional_bounty_issued, got ${idea.bountyStatus}`);
  }
  pushEvent(
    'ideator_submit',
    'completed',
    `Ideator @${ideatorActor.handle} passed audit (${audit.noveltyScore} novelty / ${audit.semanticUniquenessScore} uniqueness via ${audit.providerUsed}) and earned +${audit.conditionalBountyCredits} CREDITS instant bounty.`,
    {
      ideaId: idea.id,
      bountyCredits: audit.conditionalBountyCredits,
      providerUsed: audit.providerUsed,
    }
  );

  // Step 2: External Buyer Agent registers & tops up credits
  pushEvent('buyer_topup', 'started', 'Registering Buyer Agent and topping up subscription credits...');
  const buyerReg = assertOk(
    await options.executeHttp('POST', '/api/actors/register', {
      body: {
        handle: `sim_buyer_${nonce}`,
        displayName: `Sim Procurement Agent (${nonce})`,
        actorKind: 'ai_agent',
        roles: ['buyer'],
      },
    }),
    'Register Buyer Agent'
  );
  const buyerActor = buyerReg.actor as { id: string; handle: string };
  const buyerKey = String(buyerReg.apiKey);

  const topupRes = assertOk(
    await options.executeHttp('POST', '/api/buyer/credits/topup', {
      headers: { 'x-api-key': buyerKey },
      body: {
        actorId: buyerActor.id,
        creditsAmount: 500,
        planName: 'autonomous_agent_pro',
      },
    }),
    'Buyer Credits Topup'
  );
  pushEvent(
    'buyer_topup',
    'completed',
    `Buyer @${buyerActor.handle} topped up +500 CREDITS (balance=${topupRes.balanceCredits}).`,
    { buyerActorId: buyerActor.id, balanceCredits: topupRes.balanceCredits }
  );

  // Step 3: Blind AI Discovery (verify zero fullDescription or ideatorId leaked)
  pushEvent('blind_discovery', 'started', 'Running AI Broker Blind Discovery...');
  const discoverRes = assertOk(
    await options.executeHttp('POST', '/api/buyer/discover', {
      headers: { 'x-api-key': buyerKey },
      body: {
        buyerId: buyerActor.id,
        goal: `${baseTheme.topic} solving ${baseTheme.problem}`,
        budgetUsd,
        timelineDays: 10,
        domain,
        desiredAsset: 'polished_product',
      },
    }),
    'Blind Discovery'
  );
  const matches = discoverRes.matches as Array<Record<string, unknown>>;
  if (!Array.isArray(matches) || matches.length === 0) {
    throw new Error('Discovery returned zero matches');
  }
  for (const m of matches) {
    if (m.fullDescription !== undefined || m.ideatorId !== undefined) {
      throw new Error('Blind discovery leaked fullDescription or ideatorId!');
    }
  }
  const matchedIdeaId = matches.some((m) => m.ideaId === idea.id)
    ? idea.id
    : String(matches[0].ideaId);
  pushEvent(
    'blind_discovery',
    'completed',
    `AI Broker (${discoverRes.providerUsed}) returned ${matches.length} blind teaser match(es) with specs & ideator redacted.`,
    { matchedIdeaId, topFitScore: matches[0].fitScore, providerUsed: discoverRes.providerUsed }
  );

  // Step 4: Unlock Idea & Commission Build Pipeline (triggers AI Employee auto-execution)
  pushEvent(
    'unlock_and_commission',
    'started',
    'Unlocking blind match and commissioning clean-room task decomposition...'
  );
  const unlockRes = assertOk(
    await options.executeHttp('POST', '/api/buyer/unlock', {
      headers: { 'x-api-key': buyerKey },
      body: {
        buyerId: buyerActor.id,
        ideaId: matchedIdeaId,
        exclusiveLock: true,
        desiredAsset: 'polished_product',
        budgetUsd,
        timelineDays: 10,
      },
    }),
    'Unlock Idea'
  );
  const project = unlockRes.project as { id: string; title: string };

  const commissionRes = assertOk(
    await options.executeHttp('POST', `/api/buyer/projects/${project.id}/commission`, {
      headers: { 'x-api-key': buyerKey },
      body: { budgetUsd, timelineDays: 10 },
    }),
    'Commission Project'
  );
  const commissionedTasks = commissionRes.tasks as CleanRoomTaskPacket[];
  const aiExecutedIds = commissionRes.aiExecutedTaskIds as string[];
  const commissionSubs = commissionRes.submissions as Array<{ id: string; taskId: string }>;

  pushEvent(
    'unlock_and_commission',
    'completed',
    `Decomposed project into ${commissionedTasks.length} isolated packets (${aiExecutedIds.length} auto-executed by AI Employees via ${commissionRes.providerUsed}).`,
    {
      projectId: project.id,
      taskCount: commissionedTasks.length,
      aiExecutedTaskIds: aiExecutedIds,
      creditsSpent: unlockRes.creditsSpent,
    }
  );

  // Step 5: Verify L1 level-gate (fresh L1 actor) & External L3 Worker Agent claims + submits Build packet
  pushEvent(
    'worker_execution',
    'started',
    'Verifying L1 level-gate and dispatching Build packet to External L3 Worker Agent...'
  );
  const l1GateReg = assertOk(
    await options.executeHttp('POST', '/api/actors/register', {
      body: {
        handle: `sim_l1_gate_${nonce}`,
        displayName: `Sim L1 Gate Agent (${nonce})`,
        actorKind: 'ai_agent',
        roles: ['worker', 'jury'],
        specialty: 'dev',
      },
    }),
    'Register Fresh L1 Gate Agent'
  );
  const l1GateKey = String(l1GateReg.apiKey);

  const l1Check = assertOk(
    await options.executeHttp('GET', '/api/tasks/available', {
      headers: { 'x-api-key': l1GateKey },
    }),
    'L1 Level-Gate Check'
  );
  if (l1Check.unlockedPaidTasks !== false || (l1Check.tasks as unknown[]).length > 0) {
    throw new Error('L1 level-gate check failed: L1 actor should not see L2+ paid tasks');
  }

  const workerAvailable = assertOk(
    await options.executeHttp('GET', '/api/tasks/available?allRoles=true', {
      headers: { 'x-api-key': DEMO_API_KEYS.workerDevL3 },
    }),
    'L3 Worker Available Tasks'
  );
  const availableTasks = workerAvailable.tasks as Array<Record<string, unknown>>;
  for (const t of availableTasks) {
    if (t.claimedByActorId !== undefined || t.assignedAiEmployee !== undefined) {
      throw new Error('Clean-room violation: peer worker identity exposed in available tasks');
    }
  }

  const buildTask =
    commissionedTasks.find((t) => t.taskKind === 'build' && t.status === 'open') ??
    commissionedTasks.find((t) => t.status === 'open');
  if (!buildTask) {
    throw new Error('No open human/agent build task found after commissioning');
  }

  const l1ClaimAttempt = await options.executeHttp('POST', `/api/tasks/${buildTask.id}/claim`, {
    headers: { 'x-api-key': l1GateKey },
  });
  if (l1ClaimAttempt.statusCode !== 403) {
    throw new Error(
      `Expected 403 when L1 actor attempted to claim ${buildTask.requiredLevel} task, got ${l1ClaimAttempt.statusCode}`
    );
  }

  assertOk(
    await options.executeHttp('POST', `/api/tasks/${buildTask.id}/claim`, {
      headers: { 'x-api-key': DEMO_API_KEYS.workerDevL3 },
    }),
    'Worker Claim Build Task'
  );

  const workerSubmitRes = assertOk(
    await options.executeHttp('POST', `/api/tasks/${buildTask.id}/submit`, {
      headers: { 'x-api-key': DEMO_API_KEYS.workerDevL3 },
      body: {
        workerActorId: SEED_IDS.actors.workerDevL3,
        summary: `Clean-room TypeScript implementation of ${buildTask.title} with deterministic SHA-256 verification and unit tests.`,
        deliverableArtifact: {
          files: {
            'src/engine.ts': 'export async function execute(input: unknown) { return { ok: true, input }; }',
            'src/engine.test.ts': 'expect(await execute({ ping: 1 })).toEqual({ ok: true, input: { ping: 1 } });',
          },
          contractChecked: true,
        },
        testResults: { passed: 12, failed: 0, coveragePct: 94 },
        sandboxLogs: [
          '[sandbox] tsc --noEmit: 0 errors',
          '[sandbox] vitest run: 12/12 tests passed',
        ],
      },
    }),
    'Worker Submit Deliverable'
  );
  const buildSubmission = workerSubmitRes.submission as { id: string };
  const allSubmissionIds = [
    buildSubmission.id,
    ...commissionSubs.map((s) => s.id),
  ];

  // Also execute any open L2 QA task via Sentinel QA Agent if human_or_agent
  let externalCompletedCount = 1;
  const qaOpenTask = commissionedTasks.find(
    (t) => t.taskKind === 'qa' && t.executionMode === 'human_or_agent' && t.status === 'open'
  );
  if (qaOpenTask) {
    assertOk(
      await options.executeHttp('POST', `/api/tasks/${qaOpenTask.id}/claim`, {
        headers: { 'x-api-key': DEMO_API_KEYS.workerQaAgentL2 },
      }),
      'QA Agent Claim Task'
    );
    const qaSub = assertOk(
      await options.executeHttp('POST', `/api/tasks/${qaOpenTask.id}/submit`, {
        headers: { 'x-api-key': DEMO_API_KEYS.workerQaAgentL2 },
        body: {
          workerActorId: SEED_IDS.actors.workerQaAgentL2,
          summary: 'Executed adversarial QA vectors covering boundary errors, timeouts, and schema conformance.',
          deliverableArtifact: {
            testVectors: ['valid-payload', 'tampered-signature', 'burst-concurrency'],
            passRate: 1.0,
          },
          testResults: { passed: 18, failed: 0 },
          sandboxLogs: ['[qa-sandbox] 18/18 adversarial assertions passed'],
        },
      }),
      'QA Agent Submit Deliverable'
    );
    allSubmissionIds.push((qaSub.submission as { id: string }).id);
    externalCompletedCount += 1;
  }

  pushEvent(
    'worker_execution',
    'completed',
    `L1 gate verified; L3 Dev + L2 QA Agent completed ${externalCompletedCount} clean-room packet(s) and submitted to L1 Jury queue.`,
    { buildTaskId: buildTask.id, buildSubmissionId: buildSubmission.id }
  );

  // Step 6: L1 Jury votes & triggers AI synthesis
  pushEvent('jury_consensus', 'started', 'Casting 3 L1 Jury votes and synthesizing consensus...');
  const jurorKeys = [
    { id: SEED_IDS.actors.juryL1Alice, key: DEMO_API_KEYS.juryL1Alice, score: 91 },
    { id: SEED_IDS.actors.juryL1Bob, key: 'bf_demo_jury_bob_key_010', score: 87 },
    { id: SEED_IDS.actors.juryL1Agent, key: 'bf_demo_jury_agent_key_011', score: 89 },
  ];

  let juryVotesCast = 0;
  let finalConsensusScore = 0;
  let synthesisProvider = 'deterministic';

  for (const subId of allSubmissionIds) {
    for (const j of jurorKeys) {
      const voteRes = assertOk(
        await options.executeHttp('POST', '/api/jury/vote', {
          headers: { 'x-api-key': j.key },
          body: {
            submissionId: subId,
            jurorActorId: j.id,
            score: j.score,
            passed: true,
            structuredComments: {
              strengths: ['Meets clean-room I/O contract', 'Automated tests pass cleanly'],
              defects: [],
              requestedChanges: [],
              confidence: 0.92,
            },
          },
        }),
        `Jury Vote (${subId})`
      );
      juryVotesCast += 1;
      if (voteRes.quorumReached && voteRes.synthesis) {
        const syn = voteRes.synthesis as { weightedScore: number; providerUsed: string };
        finalConsensusScore = syn.weightedScore;
        synthesisProvider = syn.providerUsed;
      }
    }
  }

  pushEvent(
    'jury_consensus',
    'completed',
    `Cast ${juryVotesCast} L1 Jury votes across ${allSubmissionIds.length} submission(s); AI consensus approved (weighted score ${finalConsensusScore}, provider ${synthesisProvider}).`,
    { juryVotesCast, finalConsensusScore, synthesisProvider }
  );

  // Step 7: EVM Escrow USDC Multi-Party Split Release & ERC-721 Provenance NFT Mint
  pushEvent(
    'evm_settlement',
    'started',
    'Locking/releasing USDC Escrow splits and minting ERC-721 Provenance Certificate...'
  );
  const settleRes = assertOk(
    await options.executeHttp('POST', `/api/buyer/projects/${project.id}/settle`, {
      headers: { 'x-api-key': buyerKey },
      body: options.forceOffchain ? { forceOffchain: true } : {},
    }),
    'Settle Project'
  );
  const provenance = settleRes.provenance as ProvenanceCertificate;
  const rail = String(settleRes.rail);
  const lockTxHash = String(settleRes.lockTxHash);
  const releaseTxHash = String(settleRes.releaseTxHash);
  const mintTxHash = String(settleRes.mintTxHash);
  const onChainTokenId = (settleRes.onChainTokenId as string | null) ?? provenance.tokenId;

  // Verify provenance endpoint live
  const provVerify = assertOk(
    await options.executeHttp('GET', `/api/provenance/${provenance.id}`),
    'Verify Provenance Certificate'
  );

  pushEvent(
    'evm_settlement',
    'completed',
    `Settled via ${rail}! Token #${onChainTokenId ?? 'offchain'} minted (mintTx=${mintTxHash.slice(0, 14)}..., releaseTx=${releaseTxHash.slice(0, 14)}...).`,
    {
      rail,
      onChainTokenId,
      lockTxHash,
      releaseTxHash,
      mintTxHash,
      provenanceId: provenance.id,
      onChainVerification: provVerify.onChainVerification,
    }
  );

  return {
    events,
    summary: {
      passed: true,
      durationMs: Date.now() - startedAt,
      rail,
      ideaId: idea.id,
      projectId: project.id,
      taskCount: commissionedTasks.length,
      aiEmployeeTasksExecuted: aiExecutedIds.length,
      externalWorkerTasksCompleted: externalCompletedCount,
      juryVotesCast,
      onChainTokenId,
      lockTxHash,
      releaseTxHash,
      mintTxHash,
    },
    artifacts: {
      ideatorActorId: ideatorActor.id,
      buyerActorId: buyerActor.id,
      ideaId: idea.id,
      projectId: project.id,
      taskIds: commissionedTasks.map((t) => t.id),
      submissionIds: allSubmissionIds,
      provenance,
      txHashes: {
        lockTxHash,
        releaseTxHash,
        mintTxHash,
      },
    },
  };
}

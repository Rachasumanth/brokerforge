import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  BlindIdeaTeaserSchema,
  DesiredAssetTypeSchema,
  redactIdeaToTeaser,
  sanitizeTaskToCleanRoomPacket,
} from '@brokerforge/shared';
import {
  actorsRepo,
  computeTextEmbedding64,
  ideasRepo,
  ledgerRepo,
  ossRepo,
  projectsRepo,
  submissionsRepo,
  tasksRepo,
} from '@brokerforge/db';
import {
  brokerAuditIdea,
  brokerDiscoverAndMatch,
  brokerGenerateComparisonBenchmark,
  getLlmRouter,
} from '../services/aiBroker.js';
import { getEvmHealthStatus } from '../services/settlement.js';

const ChatRequestSchema = z.object({
  message: z.string().min(1).max(4000),
  history: z
    .array(
      z.object({
        role: z.enum(['user', 'assistant']),
        content: z.string(),
      })
    )
    .max(20)
    .default([]),
  desiredAsset: DesiredAssetTypeSchema.optional(),
  budgetUsd: z.number().min(50).max(1_000_000).optional(),
  domain: z.string().min(2).max(80).optional(),
});

const BrokerIntentEnum = z.enum([
  'discover_ideas',
  'compare_benchmark',
  'audit_idea',
  'worker_queue',
  'run_e2e_sim',
  'general_qa',
]);

const ClassifiedIntentSchema = z.object({
  intent: BrokerIntentEnum,
  domain: z.string().default('saas'),
  budgetUsd: z.number().min(50).max(1_000_000).default(2800),
  productTier: z.enum(['mvp', 'growth', 'enterprise']).default('mvp'),
  desiredAsset: DesiredAssetTypeSchema.default('polished_product'),
  goal: z.string().default(''),
  ideaTitle: z.string().optional(),
  ideaProblem: z.string().optional(),
  ideaDescription: z.string().optional(),
  replyText: z.string().min(1),
});

function inferDeterministicIntent(message: string): z.infer<typeof ClassifiedIntentSchema> {
  const lower = message.toLowerCase();
  const budgetMatch = message.match(/\$?\s*(\d{3,6})/);
  const budgetUsd = budgetMatch ? Math.max(100, Math.min(1_000_000, Number(budgetMatch[1]))) : 2800;

  let domain = 'saas';
  if (lower.includes('fintech') || lower.includes('tax') || lower.includes('payment') || lower.includes('treasury')) {
    domain = 'fintech';
  } else if (lower.includes('devtool') || lower.includes('webhook') || lower.includes('k8s') || lower.includes('ci') || lower.includes('api')) {
    domain = 'devtools';
  } else if (lower.includes('health') || lower.includes('medical') || lower.includes('hipaa') || lower.includes('phi')) {
    domain = 'healthtech';
  } else if (lower.includes('supply') || lower.includes('freight') || lower.includes('logistics')) {
    domain = 'supplychain';
  } else if (lower.includes('ai')) {
    domain = 'ai_infra';
  }

  const desiredAsset =
    lower.includes('raw idea') || lower.includes('only idea') || lower.includes('blueprint')
      ? 'raw_idea'
      : 'polished_product';

  if (
    lower.includes('simulate') ||
    lower.includes('simulation') ||
    lower.includes('e2e') ||
    lower.includes('end-to-end') ||
    lower.includes('end to end') ||
    lower.includes('live demo')
  ) {
    return {
      intent: 'run_e2e_sim',
      domain,
      budgetUsd,
      productTier: 'mvp',
      desiredAsset,
      goal: message,
      replyText:
        'Ready to run a live end-to-end simulation across Ideator, Blind Buyer Match, AI + Human Workers, L1 Jury synthesis, and EVM USDC Escrow + ERC-721 Provenance minting.',
    };
  }

  if (
    lower.includes('compare') ||
    lower.includes('upwork') ||
    lower.includes('cursor') ||
    lower.includes('benchmark') ||
    lower.includes('pricing') ||
    lower.includes('cheaper') ||
    lower.includes('cost vs')
  ) {
    return {
      intent: 'compare_benchmark',
      domain,
      budgetUsd,
      productTier: budgetUsd >= 12000 ? 'enterprise' : budgetUsd >= 5000 ? 'growth' : 'mvp',
      desiredAsset,
      goal: message,
      replyText: `Computed a 3-way execution benchmark at $${budgetUsd.toLocaleString()} (${domain}) comparing BrokerForge against Upwork and Cursor solo.`,
    };
  }

  if (
    lower.includes('submit idea') ||
    lower.includes('my idea') ||
    lower.includes('have an idea') ||
    lower.includes('audit idea') ||
    lower.includes('audit this idea') ||
    lower.includes('pitch:')
  ) {
    const cleaned = message.replace(/^(i have an idea( for)?|submit idea|audit( this)? idea)\s*:?\s*/i, '').trim();
    const title = cleaned.slice(0, 72) || 'AI-Verified Software Concept';
    return {
      intent: 'audit_idea',
      domain,
      budgetUsd,
      productTier: 'mvp',
      desiredAsset,
      goal: message,
      ideaTitle: title,
      ideaProblem: cleaned.length >= 15 ? cleaned : `Operational engineering bottleneck in ${domain}: ${cleaned}`,
      ideaDescription:
        cleaned.length >= 25
          ? `${cleaned} — built as clean-room modular microservices with automated QA verification and cryptographic audit trails.`
          : `Modular ${domain} automation platform solving ${cleaned} with clean-room task isolation, telemetry schemas, and verifiable SLA proofs.`,
      replyText: 'Evaluated your idea against the secured pgvector vault for novelty, feasibility, and anti-spam readiness.',
    };
  }

  if (
    lower.includes('task') ||
    lower.includes('work') ||
    lower.includes('bounty') ||
    lower.includes('claim') ||
    lower.includes('queue') ||
    lower.includes('jury') ||
    lower.includes('oss') ||
    lower.includes('level 1') ||
    lower.includes('l1')
  ) {
    return {
      intent: 'worker_queue',
      domain,
      budgetUsd,
      productTier: 'mvp',
      desiredAsset,
      goal: message,
      replyText: 'Pulled clean-room packets and Level-1 proving ground items matching your current trust level.',
    };
  }

  if (
    lower.includes('find') ||
    lower.includes('match') ||
    lower.includes('build') ||
    lower.includes('buy') ||
    lower.includes('launch') ||
    lower.includes('product') ||
    lower.includes('idea') ||
    lower.includes('webhook') ||
    lower.includes('need') ||
    lower.includes('want')
  ) {
    return {
      intent: 'discover_ideas',
      domain,
      budgetUsd,
      productTier: 'mvp',
      desiredAsset,
      goal: message,
      replyText: `Scanned the blind Idea Vault for your ${domain} goal ($${budgetUsd.toLocaleString()} budget). Specs & ideator identities stay redacted until unlocked.`,
    };
  }

  return {
    intent: 'general_qa',
    domain,
    budgetUsd,
    productTier: 'mvp',
    desiredAsset,
    goal: message,
    replyText: '',
  };
}

export async function registerBrokerRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/broker/summary', async (request) => {
    const actor = request.actor;
    const [ideas, openPackets, jurySubs, ossTickets, evm] = await Promise.all([
      ideasRepo.list(),
      tasksRepo.listOpenCleanRoomPackets(),
      submissionsRepo.listPendingJury(),
      ossRepo.listTickets(),
      getEvmHealthStatus(),
    ]);

    const vettedVaultCount = ideas.filter(
      (i) => i.antiSpamPassed && i.bountyStatus !== 'rejected_spam' && i.bountyStatus !== 'rejected_duplicate'
    ).length;

    let balanceCredits = 0;
    let balanceUsdc = 0;
    let activeProjectsCount = 0;
    if (actor) {
      const [cr, usdc, projects] = await Promise.all([
        ledgerRepo.getBalance(actor.id, 'CREDITS'),
        ledgerRepo.getBalance(actor.id, 'USDC'),
        projectsRepo.list(actor.id),
      ]);
      balanceCredits = cr;
      balanceUsdc = usdc;
      activeProjectsCount = projects.length;
    }

    return {
      vaultIdeasCount: vettedVaultCount,
      openTasksCount: openPackets.length,
      juryQueueCount: jurySubs.length,
      ossOpenCount: ossTickets.filter((t) => t.status === 'open').length,
      activeProjectsCount,
      balanceCredits,
      balanceUsdc,
      evmConnected: evm.connected,
      chainId: evm.chainId ?? null,
    };
  });

  app.post('/api/broker/chat', async (request) => {
    const body = ChatRequestSchema.parse(request.body ?? {});
    const allActors = await actorsRepo.list();
    const actor =
      request.actor ??
      allActors.find((a) => a.roles.includes('buyer')) ??
      allActors[0] ??
      null;

    const router = getLlmRouter();
    const fallbackIntent = inferDeterministicIntent(body.message);

    // 1. Classify intent using live LLM router (falls back cleanly to deterministic parser)
    let classified = fallbackIntent;
    let providerUsed = 'deterministic-fallback';

    try {
      const historySnippet = body.history
        .slice(-6)
        .map((h) => `${h.role.toUpperCase()}: ${h.content}`)
        .join('\n');

      const llmRes = await router.routeAndGenerateStructured({
        schemaName: 'BrokerChatIntent',
        schema: ClassifiedIntentSchema as unknown as z.ZodType<
          z.infer<typeof ClassifiedIntentSchema>
        >,
        temperature: 0.2,
        maxTokens: 500,
        messages: [
          {
            role: 'system',
            content: [
              'You are the Proactive AI Broker of BrokerForge (an API-first clean-room software execution marketplace).',
              'Classify the user message into ONE intent:',
              '- discover_ideas: user wants to find, match, commission, or buy an idea or software product.',
              '- compare_benchmark: user asks about cost, pricing, Upwork vs Cursor vs BrokerForge comparison.',
              '- audit_idea: user pitches or submits a raw software idea to check novelty/feasibility/bounty.',
              '- worker_queue: user asks for open clean-room tasks, bounties, L1 jury queue, or OSS proving ground tickets.',
              '- run_e2e_sim: user asks to run a live end-to-end simulation or full pipeline demo.',
              '- general_qa: general questions about how BrokerForge works (5-stage funnel, blind vault, L1 jury, EVM escrow/NFT).',
              'Return valid JSON matching the schema. Keep replyText concise (1-3 crisp sentences), direct, and actionable.',
            ].join(' '),
          },
          {
            role: 'user',
            content: [
              actor
                ? `Active actor: ${actor.displayName} (${actor.level}, roles: ${actor.roles.join(',')}, kind: ${actor.actorKind})`
                : 'Active actor: guest',
              historySnippet ? `Recent conversation:\n${historySnippet}` : '',
              `User message: ${body.message}`,
            ]
              .filter(Boolean)
              .join('\n\n'),
          },
        ],
      });

      if (llmRes.providerId !== 'deterministic-fallback') {
        classified = llmRes.data;
        providerUsed = llmRes.providerId;
      } else if (fallbackIntent.intent === 'general_qa') {
        classified = llmRes.data;
        providerUsed = llmRes.providerId;
      }
    } catch {
      // keep deterministic fallback classification
    }

    const effectiveDomain = body.domain ?? classified.domain;
    const effectiveBudget = body.budgetUsd ?? classified.budgetUsd;
    const effectiveAsset = body.desiredAsset ?? classified.desiredAsset;

    // 2. Execute real platform capability for classified intent
    if (classified.intent === 'discover_ideas') {
      const allIdeas = await ideasRepo.list();
      const eligible = allIdeas.filter((idea) => {
        if (!idea.antiSpamPassed) return false;
        if (
          idea.bountyStatus === 'rejected_spam' ||
          idea.bountyStatus === 'rejected_duplicate' ||
          idea.bountyStatus === 'pending_audit'
        ) {
          return false;
        }
        if (actor && idea.exclusiveBuyerId && idea.exclusiveBuyerId !== actor.id) {
          return false;
        }
        return true;
      });

      const discovery = await brokerDiscoverAndMatch({
        request: {
          buyerId: actor?.id,
          goal: classified.goal || body.message,
          budgetUsd: effectiveBudget,
          timelineDays: 10,
          domain: effectiveDomain,
          desiredAsset: effectiveAsset,
        },
        vaultIdeas: eligible,
        limit: 3,
      });

      const ideaMap = new Map(eligible.map((i) => [i.id, i]));
      const teasers = discovery.matches.map((m) => {
        const orig = ideaMap.get(m.ideaId);
        return BlindIdeaTeaserSchema.parse(orig ? redactIdeaToTeaser(orig, m.fitScore) : m);
      });

      return {
        reply: discovery.discoverySummary || classified.replyText,
        intent: 'discover_ideas',
        providerUsed: discovery.providerUsed || providerUsed,
        payload: {
          teasers,
          desiredAsset: effectiveAsset,
          budgetUsd: effectiveBudget,
          domain: effectiveDomain,
        },
      };
    }

    if (classified.intent === 'compare_benchmark') {
      const benchmark = await brokerGenerateComparisonBenchmark({
        budgetUsd: Math.max(100, effectiveBudget),
        domain: effectiveDomain,
        productTier: classified.productTier,
      });
      return {
        reply: benchmark.recommendationSummary.replace(/\*\*/g, '') || classified.replyText,
        intent: 'compare_benchmark',
        providerUsed,
        payload: { benchmark },
      };
    }

    if (classified.intent === 'audit_idea') {
      const title = classified.ideaTitle || body.message.slice(0, 72);
      const problemStatement =
        classified.ideaProblem || `Solves ${body.message} with verifiable engineering execution.`;
      const fullDescription =
        classified.ideaDescription ||
        `${body.message} — architected as isolated clean-room modules with automated QA, telemetry schema, and cryptographic IP provenance.`;

      const allIdeas = await ideasRepo.list();
      const vettedIdeas = allIdeas.filter(
        (i) => i.antiSpamPassed && i.bountyStatus !== 'rejected_spam' && i.bountyStatus !== 'rejected_duplicate'
      );
      const vettedIds = new Set(vettedIdeas.map((i) => i.id));
      const emb = computeTextEmbedding64(`${title} ${problemStatement} ${fullDescription}`);
      const vectorMatches = (await ideasRepo.findSimilarByEmbedding(emb, 5)).filter((m) =>
        vettedIds.has(m.idea.id)
      );

      const audit = await brokerAuditIdea({
        idea: {
          ideatorId: actor?.id ?? '00000000-0000-4000-8000-000000000003',
          title,
          problemStatement,
          fullDescription,
          domain: effectiveDomain,
          targetAudience: `${effectiveDomain} engineering and operations teams`,
          techHints: ['TypeScript', 'PostgreSQL', 'Clean-Room API'],
        },
        existingIdeas: vettedIdeas.map((i) => ({
          id: i.id,
          title: i.title,
          redactedSummary: i.redactedSummary,
          fullDescription: i.fullDescription,
          problemStatement: i.problemStatement,
          domain: i.domain,
          embedding: i.embedding ?? null,
        })),
        precomputedSimilarities: vectorMatches.map((m) => ({
          ideaId: m.idea.id,
          similarity: m.similarity,
          title: m.idea.title,
          redactedSummary: m.idea.redactedSummary,
          domain: m.idea.domain,
        })),
      });

      return {
        reply: `${audit.auditRationale} (Novelty ${audit.noveltyScore}/100 · Feasibility ${audit.feasibilityScore}/100 · Uniqueness ${audit.semanticUniquenessScore}/100).`,
        intent: 'audit_idea',
        providerUsed: audit.providerUsed || providerUsed,
        payload: {
          audit,
          draftIdea: {
            title,
            problemStatement,
            fullDescription,
            domain: effectiveDomain,
            targetAudience: `${effectiveDomain} engineering and operations teams`,
            techHints: ['TypeScript', 'PostgreSQL', 'Clean-Room API'],
          },
        },
      };
    }

    if (classified.intent === 'worker_queue') {
      const level = actor?.level ?? 'L1';
      const levelNum = actor?.levelNumber ?? 1;
      const [packets, ossTickets, juryQueue] = await Promise.all([
        tasksRepo.listOpenCleanRoomPackets({ maxLevel: level }),
        ossRepo.listTickets(),
        submissionsRepo.listPendingJury(),
      ]);

      const claimable = packets
        .filter((p) => !(p.executionMode === 'internal_ai_employee' && p.status === 'open'))
        .slice(0, 4)
        .map((t) => sanitizeTaskToCleanRoomPacket(t));

      const openOss = ossTickets.filter((t) => t.status === 'open').slice(0, 3);

      return {
        reply:
          levelNum < 2
            ? `Account is at ${level} (${actor?.xp ?? 0}/100 XP). Paid L2+ packets are gated until L2—here are open L1 Jury (${juryQueue.length}) and AI-maintained OSS tickets (+XP) to level up.`
            : `Found ${claimable.length} clean-room packet(s) available up to ${level} (peer identities redacted).`,
        intent: 'worker_queue',
        providerUsed,
        payload: {
          actorLevel: level,
          actorXp: actor?.xp ?? 0,
          unlockedPaidTasks: levelNum >= 2,
          tasks: claimable,
          ossTickets: openOss,
          juryQueueCount: juryQueue.length,
        },
      };
    }

    if (classified.intent === 'run_e2e_sim') {
      return {
        reply: classified.replyText,
        intent: 'run_e2e_sim',
        providerUsed,
        payload: {
          simConfig: {
            domain: effectiveDomain,
            budgetUsd: Math.max(200, effectiveBudget),
            useEvm: true,
          },
        },
      };
    }

    // general_qa — ground response in real platform state via LLMRouter
    const [ideas, tasks, jury, evm] = await Promise.all([
      ideasRepo.list(),
      tasksRepo.listOpenCleanRoomPackets(),
      submissionsRepo.listPendingJury(),
      getEvmHealthStatus(),
    ]);
    const stats = {
      vaultIdeasCount: ideas.filter((i) => i.antiSpamPassed).length,
      openTasksCount: tasks.length,
      juryQueueCount: jury.length,
      evmConnected: evm.connected,
      chainId: evm.chainId ?? null,
    };

    let qaReply =
      'BrokerForge is an AI-brokered software execution platform. Tell me what you want to build or buy (e.g. "$3,000 webhook product"), pitch a startup idea for an instant bounty audit, ask for clean-room tasks at your level, compare costs vs Upwork/Cursor, or ask me to run a live EVM E2E simulation.';

    try {
      const gen = await router.routeAndGenerate({
        temperature: 0.3,
        maxTokens: 320,
        messages: [
          {
            role: 'system',
            content: [
              'You are the BrokerForge AI Broker assistant.',
              'Answer clearly and concisely in plain prose (no noisy bullet walls).',
              `Live state: ${stats.vaultIdeasCount} vetted ideas in Blind Vault, ${stats.openTasksCount} open clean-room task packets, ${stats.juryQueueCount} items in L1 Jury queue, EVM ${stats.evmConnected ? `connected on chain ${stats.chainId}` : 'offchain mode'}.`,
              'Explain how users can: (1) discover blind-matched vault ideas & commission AI+Human builds, (2) submit novel ideas for instant bounty credits, (3) earn L1 XP via Crowd Jury & OSS to unlock paid Uber-style packets, or (4) run the full E2E EVM pipeline.',
            ].join(' '),
          },
          { role: 'user', content: body.message },
        ],
      });
      if (gen.providerId !== 'deterministic-fallback' && gen.text.trim()) {
        qaReply = gen.text.trim();
        providerUsed = gen.providerId;
      }
    } catch {
      // keep concise fallback guidance
    }

    return {
      reply: qaReply,
      intent: 'general_qa',
      providerUsed,
      payload: { stats },
    };
  });
}

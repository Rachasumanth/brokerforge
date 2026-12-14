import {
  BenchmarkBreakdown,
  BenchmarkRequest,
  ComparisonBenchmark,
  ComparisonBenchmarkSchema,
  LLMRouterInterface,
} from '@brokerforge/shared';
import { z } from 'zod';

export interface BenchmarkPlatformMetrics {
  sampleProjects: number;
  avgProjectBudgetUsd: number;
  avgTaskBountyUsd: number;
  avgJuryScore: number;
  avgTasksPerProject: number;
}

export interface BenchmarkOptions {
  router?: LLMRouterInterface;
  useLlmSummary?: boolean;
  platformMetrics?: BenchmarkPlatformMetrics;
}

const LlmBenchmarkRefinementSchema = z.object({
  recommendationSummary: z.string().min(30).max(1000),
  brokerforgeTradeoffNote: z.string().min(10).max(280).optional(),
  upworkAdjustments: z
    .object({
      estimatedTimelineDays: z.number().min(3).max(180).optional(),
      buyerManagementHours: z.number().min(2).max(200).optional(),
      tradeoffNote: z.string().min(10).max(280).optional(),
    })
    .optional(),
  cursorAdjustments: z
    .object({
      estimatedTimelineDays: z.number().min(3).max(180).optional(),
      buyerManagementHours: z.number().min(4).max(400).optional(),
      tradeoffNote: z.string().min(10).max(280).optional(),
    })
    .optional(),
});

interface DomainRates {
  devHourly: number;
  qaHourly: number;
  gtmHourly: number;
  label: string;
}

function getDomainRates(domain: string): DomainRates {
  const d = domain.toLowerCase();
  if (
    d.includes('fintech') ||
    d.includes('health') ||
    d.includes('security') ||
    d.includes('crypto') ||
    d.includes('compliance')
  ) {
    return {
      devHourly: 105,
      qaHourly: 68,
      gtmHourly: 85,
      label: 'regulated-domain specialist rates',
    };
  }
  if (d.includes('devtool') || d.includes('infra') || d.includes('ai') || d.includes('data')) {
    return {
      devHourly: 95,
      qaHourly: 60,
      gtmHourly: 75,
      label: 'systems/devtools specialist rates',
    };
  }
  return {
    devHourly: 82,
    qaHourly: 52,
    gtmHourly: 68,
    label: 'standard SaaS/commerce rates',
  };
}

function allocateExactBudget(
  budgetUsd: number,
  weights: Array<{ item: string; share: number; notes: string }>
): Array<{ item: string; costUsd: number; notes: string }> {
  const totalWeight = weights.reduce((acc, w) => acc + w.share, 0) || 1;
  let running = 0;
  return weights.map((w, idx) => {
    if (idx === weights.length - 1) {
      return {
        item: w.item,
        costUsd: Math.max(0, Number((budgetUsd - running).toFixed(2))),
        notes: w.notes,
      };
    }
    const costUsd = Math.round((w.share / totalWeight) * budgetUsd);
    running += costUsd;
    return {
      item: w.item,
      costUsd,
      notes: w.notes,
    };
  });
}

/**
 * Generates an honest, transparent side-by-side comparison for the exact Buyer budget `$X`
 * across BrokerForge, Upwork multi-freelancer hiring, and Cursor/ChatGPT solo building.
 */
export async function generateComparisonBenchmark(
  request: BenchmarkRequest,
  options: BenchmarkOptions = {}
): Promise<ComparisonBenchmark> {
  const budgetUsd = Math.max(100, Math.round(request.budgetUsd));
  const domain = request.domain.trim() || 'saas';
  const tier = request.productTier;
  const rates = getDomainRates(domain);

  const tierSpec = {
    mvp: {
      bfDays: budgetUsd < 600 ? 4 : 7,
      bfMgmtHours: 2,
      bfQaScore: 89,
      upDevHrs: 38,
      upQaHrs: 12,
      upGtmHrs: 12,
      upDays: 21,
      upMgmtHours: 22,
      upQaScore: 64,
      cursorSubUsd: 40,
      cursorOverageUsd: 35,
      cursorDays: 24,
      cursorHours: 48,
      cursorQaScore: 34,
    },
    growth: {
      bfDays: 14,
      bfMgmtHours: 3.5,
      bfQaScore: 92,
      upDevHrs: 95,
      upQaHrs: 26,
      upGtmHrs: 24,
      upDays: 38,
      upMgmtHours: 42,
      upQaScore: 68,
      cursorSubUsd: 120,
      cursorOverageUsd: 140,
      cursorDays: 45,
      cursorHours: 115,
      cursorQaScore: 36,
    },
    enterprise: {
      bfDays: 28,
      bfMgmtHours: 6,
      bfQaScore: 94,
      upDevHrs: 210,
      upQaHrs: 55,
      upGtmHrs: 40,
      upDays: 68,
      upMgmtHours: 75,
      upQaScore: 71,
      cursorSubUsd: 280,
      cursorOverageUsd: 420,
      cursorDays: 85,
      cursorHours: 240,
      cursorQaScore: 38,
    },
  }[tier];

  // Ground BrokerForge estimates in live DB platformMetrics when available
  const metrics = options.platformMetrics;
  const hasLiveMetrics = Boolean(metrics && metrics.sampleProjects > 0);
  let bfQaScore = tierSpec.bfQaScore;
  let bfDays = tierSpec.bfDays;

  if (metrics && metrics.sampleProjects > 0) {
    if (metrics.avgJuryScore > 0) {
      const weight = Math.min(0.75, metrics.sampleProjects / (metrics.sampleProjects + 2));
      bfQaScore = Math.round(
        Math.max(50, Math.min(99, tierSpec.bfQaScore * (1 - weight) + metrics.avgJuryScore * weight))
      );
    }
    if (metrics.avgTasksPerProject > 0) {
      const taskScale = Math.max(0.75, Math.min(1.4, metrics.avgTasksPerProject / 4));
      bfDays = Math.max(1, Math.round(tierSpec.bfDays * taskScale));
    }
  }

  // BrokerForge itemized breakdown summing strictly to exact buyer budgetUsd
  const isMicroBudget = budgetUsd < 750;
  const liveBountyNote =
    metrics && metrics.sampleProjects > 0 && metrics.avgTaskBountyUsd > 0
      ? ` (live DB avg task bounty $${Math.round(metrics.avgTaskBountyUsd)} across ~${metrics.avgTasksPerProject.toFixed(1)} packets/project)`
      : '';
  const liveJuryNote =
    metrics && metrics.sampleProjects > 0 && metrics.avgJuryScore > 0
      ? ` (live DB avg jury score ${metrics.avgJuryScore.toFixed(1)}/100 across ${metrics.sampleProjects} project(s))`
      : '';

  const bfLineItems = allocateExactBudget(budgetUsd, [
    {
      item: 'Idea Vault Blind Match, Uniqueness Audit & Priority Hash',
      share: 10,
      notes: 'Vetted concept match + conditional ideator bounty + anti-clone hash',
    },
    {
      item: isMicroBudget
        ? 'Clean-Room Build Packets (AI Employee + L2/L3 Review)'
        : 'Tiered Clean-Room Build Packets (L3-L5 Human / External Agent)',
      share: 42,
      notes:
        (isMicroBudget
          ? 'Smaller budget routes simple modules to AI Employees to protect quality'
          : 'Fungible I/O-isolated engineering packets with pre-announced USDC bounties') +
        liveBountyNote,
    },
    {
      item: 'Automated QA & Telemetry Analytics AI Employees',
      share: 16,
      notes: 'Adversarial contract test suite + zero-PII event/SLO tracking plan',
    },
    {
      item: 'L1 Multi-Juror Consensus & Sandbox Verification Pool',
      share: 10,
      notes:
        'Outlier-weighted 3-juror review + automated AI revision ticket loop' + liveJuryNote,
    },
    {
      item: 'Clean-Room GTM Positioning, Landing Copy & Launch Kit',
      share: 12,
      notes: 'Technical docs, curl quickstarts, and competitive positioning bundle',
    },
    {
      item: 'Escrow Settlement & ERC-721 IP Provenance Certificate',
      share: 10,
      notes: 'Atomic multi-party USDC split release + immutable work-for-hire provenance',
    },
  ]);

  const brokerforge: BenchmarkBreakdown = {
    platform: 'brokerforge',
    label: 'BrokerForge (AI Broker + Clean-Room Workers + L1 Jury)',
    estimatedTotalUsd: budgetUsd,
    estimatedTimelineDays: bfDays,
    buyerManagementHours: tierSpec.bfMgmtHours,
    independentQaScore: bfQaScore,
    includesIdeationVault: true,
    includesAnalyticsAndGtm: true,
    includesIpProvenance: true,
    lineItems: bfLineItems,
    risksAndTradeoffs: [
      ...(hasLiveMetrics && metrics
        ? [
            `Grounded in ${metrics.sampleProjects} live BrokerForge DB project(s) averaging $${Math.round(metrics.avgProjectBudgetUsd)} budget, $${Math.round(metrics.avgTaskBountyUsd)} task bounty, and ${metrics.avgJuryScore.toFixed(1)}/100 jury score.`,
          ]
        : []),
      isMicroBudget
        ? `At $${budgetUsd}, core build packets lean heavily on internal AI Employees rather than L4-L5 human specialists.`
        : 'Requires clear upfront goal alignment during AI discovery before packets lock into clean-room execution.',
      'Strict clean-room isolation prevents peer context leakage, but cross-module architecture changes incur a jury revision turn.',
      'L1 consensus verification adds 12-24h review latency before final escrow release.',
    ],
  };

  // Upwork honest equivalent scope cost across Dev + QA + Marketer + platform fees
  const baselineUpworkSubtotal =
    tierSpec.upDevHrs * rates.devHourly +
    tierSpec.upQaHrs * rates.qaHourly +
    tierSpec.upGtmHrs * rates.gtmHourly;
  const scaleFactor =
    budgetUsd > baselineUpworkSubtotal ? budgetUsd / baselineUpworkSubtotal : 1;

  const upDevCost = Math.round(tierSpec.upDevHrs * rates.devHourly * scaleFactor);
  const upQaCost = Math.round(tierSpec.upQaHrs * rates.qaHourly * scaleFactor);
  const upGtmCost = Math.round(tierSpec.upGtmHrs * rates.gtmHourly * scaleFactor);
  const upFeeCost = Math.round((upDevCost + upQaCost + upGtmCost) * 0.08);
  const upTotal = upDevCost + upQaCost + upGtmCost + upFeeCost;

  const upwork: BenchmarkBreakdown = {
    platform: 'upwork',
    label: 'Upwork (Manual Freelancer Hiring & Coordination)',
    estimatedTotalUsd: upTotal,
    estimatedTimelineDays: tierSpec.upDays,
    buyerManagementHours: tierSpec.upMgmtHours,
    independentQaScore: tierSpec.upQaScore,
    includesIdeationVault: false,
    includesAnalyticsAndGtm: false,
    includesIpProvenance: false,
    lineItems: [
      {
        item: `Senior/Mid ${domain} Developer (${Math.round(tierSpec.upDevHrs * scaleFactor)}h @ $${rates.devHourly}/h)`,
        costUsd: upDevCost,
        notes: `Reflects ${rates.label}; excludes vetting/interview time`,
      },
      {
        item: `Freelance QA Engineer (${Math.round(tierSpec.upQaHrs * scaleFactor)}h @ $${rates.qaHourly}/h)`,
        costUsd: upQaCost,
        notes: 'Separate hire required; no standardized sandbox or multi-juror consensus',
      },
      {
        item: `Analytics & GTM Marketer (${Math.round(tierSpec.upGtmHrs * scaleFactor)}h @ $${rates.gtmHourly}/h)`,
        costUsd: upGtmCost,
        notes: 'Requires separate onboarding and context transfer',
      },
      {
        item: 'Marketplace & Contract Admin Fee (~8%)',
        costUsd: upFeeCost,
        notes: 'Client processing + milestone admin overhead',
      },
    ],
    risksAndTradeoffs: [
      `Buyer spends ~${tierSpec.upMgmtHours} hours writing specs, interviewing candidates, and bridging handoffs between Dev, QA, and Marketing.`,
      'No vetted idea vault or semantic duplicate check — buyer brings and validates concept alone.',
      'Shared repo access creates IP exposure across freelancers with no cryptographic priority/provenance NFT.',
      upTotal > budgetUsd
        ? `Full ${tier} scope exceeds your $${budgetUsd} budget by ~$${upTotal - budgetUsd} at market hourly rates.`
        : 'Hourly billing incentives can drift past milestone estimates if requirements evolve.',
    ],
  };

  // Cursor / ChatGPT Solo honest breakdown
  const cursorTotal = tierSpec.cursorSubUsd + tierSpec.cursorOverageUsd;
  const cursorSolo: BenchmarkBreakdown = {
    platform: 'cursor_solo',
    label: 'Cursor / ChatGPT Solo (DIY Prompting)',
    estimatedTotalUsd: cursorTotal,
    estimatedTimelineDays: tierSpec.cursorDays,
    buyerManagementHours: tierSpec.cursorHours,
    independentQaScore: tierSpec.cursorQaScore,
    includesIdeationVault: false,
    includesAnalyticsAndGtm: false,
    includesIpProvenance: false,
    lineItems: [
      {
        item: 'Cursor Pro + ChatGPT Plus Subscriptions',
        costUsd: tierSpec.cursorSubUsd,
        notes: `${tier.toUpperCase()} timeline tooling subscription cost`,
      },
      {
        item: 'Extra Frontier API Tokens & Sandbox Infra',
        costUsd: tierSpec.cursorOverageUsd,
        notes: 'Rate-limit top-ups and iterative debugging runs',
      },
      {
        item: 'Independent Crowd QA Jury / GTM / Analytics Bundle',
        costUsd: 0,
        notes: 'Not included — builder must author tests, telemetry, and launch assets solo',
      },
    ],
    risksAndTradeoffs: [
      `Lowest cash spend ($${cursorTotal}), but demands ~${tierSpec.cursorHours} hours of hands-on prompting, debugging, and integration from you.`,
      'Zero independent QA jury: self-written tests share the same blind spots as the generated code.',
      'Context-window degradation across multi-file architectures slows down non-trivial builds.',
      'Zero vetted idea discovery, zero turnkey GTM assets, and no cryptographic IP provenance trail.',
    ],
  };

  const liveMetricsClause =
    hasLiveMetrics && metrics
      ? ` Grounded in ${metrics.sampleProjects} live platform project(s) (avg budget $${Math.round(metrics.avgProjectBudgetUsd)}, avg jury score ${metrics.avgJuryScore.toFixed(1)}/100).`
      : '';

  let recommendationSummary = `For a $${budgetUsd} ${domain} ${tier.toUpperCase()} budget: BrokerForge delivers a turnkey vetted-idea + clean-room build + independent L1 QA jury + analytics/GTM + on-chain provenance bundle inside your exact $${budgetUsd} cap in ~${bfDays} days (~${tierSpec.bfMgmtHours}h of your time).${liveMetricsClause} Upwork estimates ~$${upTotal} across separate Dev/QA/GTM hires plus ${tierSpec.upMgmtHours}h of buyer coordination, while Cursor/ChatGPT solo costs only ~$${cursorTotal} in subscriptions but requires ~${tierSpec.cursorHours}h of solo engineering with no independent QA jury or GTM package.`;

  if (options.router && options.useLlmSummary !== false) {
    try {
      const llmRes = await options.router.routeAndGenerateStructured({
        schemaName: 'BenchmarkComparisonRefinement',
        schema: LlmBenchmarkRefinementSchema,
        temperature: 0.25,
        maxTokens: 600,
        messages: [
          {
            role: 'system',
            content: [
              'You are a pragmatic technical procurement analyst comparing BrokerForge, Upwork, and Cursor/ChatGPT Solo.',
              'Refine the market comparison notes and write a balanced, honest 2-3 sentence executive recommendationSummary referencing the exact numbers provided without hype.',
              'Only provide optional numeric adjustments for Upwork or Cursor if domain complexity warrants them; preserve exact budget realism.',
            ].join(' '),
          },
          {
            role: 'user',
            content: JSON.stringify({
              budgetUsd,
              domain,
              tier,
              livePlatformMetrics: hasLiveMetrics ? metrics : null,
              brokerforge: {
                totalUsd: brokerforge.estimatedTotalUsd,
                days: brokerforge.estimatedTimelineDays,
                mgmtHours: brokerforge.buyerManagementHours,
                qaScore: brokerforge.independentQaScore,
              },
              upwork: {
                totalUsd: upwork.estimatedTotalUsd,
                days: upwork.estimatedTimelineDays,
                mgmtHours: upwork.buyerManagementHours,
                qaScore: upwork.independentQaScore,
              },
              cursorSolo: {
                totalUsd: cursorSolo.estimatedTotalUsd,
                days: cursorSolo.estimatedTimelineDays,
                mgmtHours: cursorSolo.buyerManagementHours,
                qaScore: cursorSolo.independentQaScore,
              },
            }),
          },
        ],
      });

      const refined = llmRes.data;
      if (refined.recommendationSummary.trim().length >= 30) {
        recommendationSummary = refined.recommendationSummary.trim();
      }
      if (refined.brokerforgeTradeoffNote) {
        brokerforge.risksAndTradeoffs.push(refined.brokerforgeTradeoffNote.trim());
      }
      if (refined.upworkAdjustments) {
        if (typeof refined.upworkAdjustments.estimatedTimelineDays === 'number') {
          upwork.estimatedTimelineDays = Math.max(
            brokerforge.estimatedTimelineDays + 1,
            Math.round(refined.upworkAdjustments.estimatedTimelineDays)
          );
        }
        if (typeof refined.upworkAdjustments.buyerManagementHours === 'number') {
          upwork.buyerManagementHours = Math.max(
            brokerforge.buyerManagementHours + 2,
            Math.round(refined.upworkAdjustments.buyerManagementHours)
          );
        }
        if (refined.upworkAdjustments.tradeoffNote) {
          upwork.risksAndTradeoffs.push(refined.upworkAdjustments.tradeoffNote.trim());
        }
      }
      if (refined.cursorAdjustments) {
        if (typeof refined.cursorAdjustments.estimatedTimelineDays === 'number') {
          cursorSolo.estimatedTimelineDays = Math.max(
            brokerforge.estimatedTimelineDays + 1,
            Math.round(refined.cursorAdjustments.estimatedTimelineDays)
          );
        }
        if (typeof refined.cursorAdjustments.buyerManagementHours === 'number') {
          cursorSolo.buyerManagementHours = Math.max(
            brokerforge.buyerManagementHours + 5,
            Math.round(refined.cursorAdjustments.buyerManagementHours)
          );
        }
        if (refined.cursorAdjustments.tradeoffNote) {
          cursorSolo.risksAndTradeoffs.push(refined.cursorAdjustments.tradeoffNote.trim());
        }
      }
    } catch {
      // Keep crisp DB-grounded deterministic comparison if LLM fails/rate-limits
    }
  }

  return ComparisonBenchmarkSchema.parse({
    budgetUsd,
    domain,
    productTier: tier,
    brokerforge,
    upwork,
    cursorSolo,
    recommendationSummary,
  });
}

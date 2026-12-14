import {
  BlindIdeaTeaser,
  BuyerDiscoveryRequest,
  BuyerDiscoveryResponse,
  BuyerDiscoveryResponseSchema,
  DesiredAssetType,
  LLMRouterInterface,
  VaultIdea,
  redactIdeaToTeaser,
} from '@brokerforge/shared';
import { z } from 'zod';
import { createLLMRouterFromEnv, LLMRouter } from './router.js';
import { computeCombinedTextSimilarity, computeTextEmbedding128 } from './similarity.js';

export interface DiscoverAndMatchInput {
  request: BuyerDiscoveryRequest;
  vaultIdeas: VaultIdea[];
  goalEmbedding?: number[];
  limit?: number;
  router?: LLMRouterInterface;
  allowFallback?: boolean;
}

const LlmDiscoverySchema = z.object({
  discoverySummary: z.string().min(15).max(900),
  recommendedAsset: z.enum(['raw_idea', 'polished_product']),
  fitAdjustments: z
    .array(
      z.object({
        ideaId: z.string(),
        fitScore: z.number().min(0).max(100),
      })
    )
    .optional(),
});

function computeDeterministicFitScore(
  idea: VaultIdea,
  request: BuyerDiscoveryRequest,
  goalEmbedding: number[]
): number {
  const goalText = `${request.domain} ${request.goal}`;
  const ideaText = `${idea.domain} ${idea.redactedSummary} ${idea.problemStatement} ${idea.title}`;
  const semanticSim = computeCombinedTextSimilarity(
    goalText,
    goalEmbedding,
    ideaText,
    idea.embedding
  );

  let score = 38 + semanticSim * 35;

  if (idea.domain.toLowerCase() === request.domain.toLowerCase()) {
    score += 20;
  } else if (
    idea.domain.toLowerCase().includes(request.domain.toLowerCase()) ||
    request.domain.toLowerCase().includes(idea.domain.toLowerCase())
  ) {
    score += 10;
  }

  const targetCost =
    request.desiredAsset === 'raw_idea' ? idea.rawIdeaValuationUsd : idea.suggestedBuildBudgetUsd;
  if (targetCost > 0) {
    if (request.budgetUsd >= targetCost) {
      score += 12;
    } else if (request.budgetUsd >= targetCost * 0.75) {
      score += 6;
    } else {
      score -= 8;
    }
  }

  const avgQuality =
    (idea.noveltyScore + idea.feasibilityScore + idea.semanticUniquenessScore) / 3;
  score += (avgQuality - 75) * 0.25;

  return Math.round(Math.max(20, Math.min(99, score)));
}

function redactSummaryAgainstCatalog(summary: string, ideas: VaultIdea[]): string {
  let clean = summary;
  for (const idea of ideas) {
    if (idea.title && idea.title.length >= 6) {
      clean = clean.split(idea.title).join(`[Vault Concept #${idea.id.slice(0, 6)}]`);
    }
    if (idea.ideatorId) {
      clean = clean.split(idea.ideatorId).join('[redacted-ideator]');
    }
  }
  return clean;
}

/**
 * Conducts Buyer needs discovery and scores hidden Vault ideas without leaking full specs,
 * titles, or ideator identities. Returns redacted `BlindIdeaTeaser` matches only.
 */
export async function discoverAndMatch(
  input: DiscoverAndMatchInput
): Promise<BuyerDiscoveryResponse> {
  const { request, vaultIdeas } = input;
  const limit = Math.max(1, Math.min(10, input.limit ?? 3));

  const eligibleIdeas = vaultIdeas.filter((idea) => {
    if (!idea.antiSpamPassed) return false;
    if (
      idea.bountyStatus === 'rejected_spam' ||
      idea.bountyStatus === 'rejected_duplicate' ||
      idea.bountyStatus === 'pending_audit'
    ) {
      return false;
    }
    if (
      idea.bountyStatus === 'vault_locked_exclusive' &&
      idea.exclusiveBuyerId &&
      idea.exclusiveBuyerId !== request.buyerId
    ) {
      return false;
    }
    return true;
  });

  if (eligibleIdeas.length === 0) {
    return BuyerDiscoveryResponseSchema.parse({
      discoverySummary: `No vetted ideas currently match ${request.domain} within your parameters. Consider submitting a custom commission or broadening domain filters.`,
      recommendedAsset: request.desiredAsset,
      matches: [],
      providerUsed: 'deterministic-empty',
    });
  }

  const router =
    input.router ??
    createLLMRouterFromEnv({
      includeFallback: input.allowFallback !== false,
    });

  const goalText = `${request.domain} ${request.goal}`;
  let goalEmbedding: number[];
  if (input.goalEmbedding && input.goalEmbedding.length > 0) {
    goalEmbedding = input.goalEmbedding;
  } else {
    const maybeEmbedder = router as Partial<LLMRouter>;
    if (typeof maybeEmbedder.embedText === 'function') {
      try {
        goalEmbedding = await maybeEmbedder.embedText(goalText);
      } catch (err) {
        if (input.allowFallback === false) throw err;
        goalEmbedding = computeTextEmbedding128(goalText);
      }
    } else {
      goalEmbedding = computeTextEmbedding128(goalText);
    }
  }

  const scored = eligibleIdeas
    .map((idea) => ({
      idea,
      fitScore: computeDeterministicFitScore(idea, request, goalEmbedding),
    }))
    .sort((a, b) => b.fitScore - a.fitScore)
    .slice(0, limit);

  const redactedCandidates = scored.map((entry) =>
    redactIdeaToTeaser(entry.idea, entry.fitScore)
  );

  let discoverySummary = '';
  let recommendedAsset: DesiredAssetType = request.desiredAsset;
  let providerUsed = 'deterministic-fallback';
  const fitMap = new Map<string, number>(scored.map((s) => [s.idea.id, s.fitScore]));

  try {
    const llmRes = await router.routeAndGenerateStructured({
      schemaName: 'BuyerDiscovery',
      schema: LlmDiscoverySchema,
      temperature: 0.2,
      messages: [
        {
          role: 'system',
          content: [
            'You are the BrokerForge AI Broker conducting confidential Buyer Needs Discovery.',
            'Summarize how the hidden redacted vault candidates align with the Buyer goal, budget, and timeline.',
            'NEVER invent or expose secret titles, full specs, or creator identities — refer only to ideaId prefixes and redactedTeaser capabilities.',
            'For fitAdjustments, return integer fitScore on a 0-100 scale (e.g. 88, NOT 0.88) using exact ideaId UUIDs.',
            'Recommend raw_idea if budget < $600 or buyer only wants IP lock; otherwise polished_product if buyer wants turnkey build.',
          ].join(' '),
        },
        {
          role: 'user',
          content: JSON.stringify({
            buyerRequirements: {
              goal: request.goal,
              budgetUsd: request.budgetUsd,
              timelineDays: request.timelineDays,
              domain: request.domain,
              desiredAsset: request.desiredAsset,
            },
            redactedCandidates,
          }),
        },
      ],
    });

    discoverySummary = redactSummaryAgainstCatalog(llmRes.data.discoverySummary, eligibleIdeas);
    recommendedAsset = llmRes.data.recommendedAsset;
    providerUsed = llmRes.providerId;

    for (const adj of llmRes.data.fitAdjustments ?? []) {
      if (fitMap.has(adj.ideaId)) {
        const base = fitMap.get(adj.ideaId)!;
        const normalizedLlmFit = adj.fitScore > 0 && adj.fitScore <= 1 ? adj.fitScore * 100 : adj.fitScore;
        // Blend deterministic grounding with LLM fit judgment so ordering stays grounded
        fitMap.set(adj.ideaId, Math.round(base * 0.65 + normalizedLlmFit * 0.35));
      }
    }
  } catch (err) {
    if (input.allowFallback === false) throw err;
    const topMatch = redactedCandidates[0];
    recommendedAsset =
      request.desiredAsset === 'raw_idea' || request.budgetUsd < 600
        ? 'raw_idea'
        : 'polished_product';
    discoverySummary = `Matched ${redactedCandidates.length} vetted ${request.domain} vault concept(s) for your ${request.timelineDays}-day / $${request.budgetUsd} scope. Top candidate (${topMatch.priorityHashPrefix}) scores ${topMatch.fitScore}% fit with ${topMatch.feasibilityScore}/100 feasibility; unlock with credits to inspect full architecture and commission clean-room build packets.`;
    providerUsed = 'deterministic-fallback';
  }

  const finalMatches: BlindIdeaTeaser[] = scored
    .map((entry) => redactIdeaToTeaser(entry.idea, fitMap.get(entry.idea.id) ?? entry.fitScore))
    .sort((a, b) => b.fitScore - a.fitScore);

  return BuyerDiscoveryResponseSchema.parse({
    discoverySummary,
    recommendedAsset,
    matches: finalMatches,
    providerUsed,
  });
}

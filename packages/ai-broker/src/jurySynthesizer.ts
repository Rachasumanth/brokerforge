import {
  CleanRoomTaskPacket,
  JuryConsensusSchema,
  JuryVote,
  LLMRouterInterface,
} from '@brokerforge/shared';
import { z } from 'zod';
import { createLLMRouterFromEnv } from './router.js';
import { sanitizeCleanRoomText } from './taskDecomposer.js';

export interface SynthesizeJuryInput {
  submissionId: string;
  projectId: string;
  votes: JuryVote[];
  taskPacket?: Pick<CleanRoomTaskPacket, 'title' | 'objective' | 'acceptanceCriteria' | 'taskKind'>;
  passThreshold?: number;
  router?: LLMRouterInterface;
  allowFallback?: boolean;
}

export interface JurorWeightDetail {
  jurorActorId: string;
  rawScore: number;
  effectiveWeight: number;
  isOutlier: boolean;
  outlierReason: string | null;
}

export interface SynthesizeJuryResult {
  submissionId: string;
  projectId: string;
  weightedScore: number;
  voteCount: number;
  passed: boolean;
  synthesizedRevisionTicket: string | null;
  cleanRoomRevisionPrompt: string | null;
  outlierJurorIds: string[];
  jurorWeights: JurorWeightDetail[];
  actionItems: string[];
  providerUsed: string;
}

const LlmJurySynthesisSchema = z.object({
  synthesizedRevisionTicket: z.string().min(10).max(900),
  cleanRoomRevisionPrompt: z.string().min(10).max(1200),
  actionItems: z.array(z.string().min(3)).min(1).max(8),
});

const LOW_EFFORT_PHRASES = new Set([
  'ok',
  'okay',
  'lgtm',
  'good',
  'bad',
  'nice',
  'pass',
  'fail',
  'looks good',
  'no',
  'yes',
  'none',
  'n/a',
  'na',
]);

function assessJurorVotes(votes: JuryVote[]): {
  jurorWeights: JurorWeightDetail[];
  weightedScore: number;
  outlierJurorIds: string[];
  weightedPassFraction: number;
} {
  const sortedScores = votes.map((v) => v.score).sort((a, b) => a - b);
  const medianScore = sortedScores[Math.floor(sortedScores.length / 2)] ?? 0;

  const jurorWeights: JurorWeightDetail[] = [];
  const outlierJurorIds: string[] = [];

  let weightSum = 0;
  let scoreSum = 0;
  let passWeightSum = 0;

  for (const vote of votes) {
    let weight = Math.max(0.05, Math.min(1, vote.outlierWeight ?? 1));
    const reasons: string[] = [];

    const allComments = [
      ...vote.structuredComments.strengths,
      ...vote.structuredComments.defects,
      ...vote.structuredComments.requestedChanges,
    ]
      .map((s) => s.trim())
      .filter(Boolean);

    const substantiveChars = allComments
      .filter((c) => !LOW_EFFORT_PHRASES.has(c.toLowerCase()))
      .join(' ').length;

    if (substantiveChars < 12) {
      weight = Math.min(weight, 0.2);
      reasons.push('low-effort/generic commentary');
    }

    if (vote.structuredComments.confidence < 0.25) {
      weight = Math.min(weight, 0.3);
      reasons.push('ultra-low confidence');
    }

    if ((vote.score >= 85 && !vote.passed) || (vote.score <= 45 && vote.passed)) {
      weight = Math.min(weight, 0.25);
      reasons.push('contradictory score vs pass/fail vote');
    }

    const diffFromMedian = Math.abs(vote.score - medianScore);
    if (votes.length >= 3 && diffFromMedian > 25) {
      weight = Math.min(weight, 0.2);
      reasons.push(`score outlier (${vote.score} vs median ${medianScore})`);
    }

    const isOutlier = weight < 0.5;
    if (isOutlier) {
      outlierJurorIds.push(vote.jurorActorId);
    }

    jurorWeights.push({
      jurorActorId: vote.jurorActorId,
      rawScore: vote.score,
      effectiveWeight: Number(weight.toFixed(3)),
      isOutlier,
      outlierReason: reasons.length > 0 ? reasons.join('; ') : null,
    });

    weightSum += weight;
    scoreSum += vote.score * weight;
    if (vote.passed) passWeightSum += weight;
  }

  const weightedScore = Number((scoreSum / (weightSum || 1)).toFixed(2));
  const weightedPassFraction = passWeightSum / (weightSum || 1);

  return {
    jurorWeights,
    weightedScore,
    outlierJurorIds,
    weightedPassFraction,
  };
}

/**
 * Aggregates Level-1 human/agent jury votes using consensus outlier/spam weighting,
 * and synthesizes concrete, clean-room sanitized revision tickets when fixes are required.
 */
export async function synthesizeJuryFeedback(
  input: SynthesizeJuryInput
): Promise<SynthesizeJuryResult> {
  const passThreshold = input.passThreshold ?? 75;
  const { submissionId, projectId, votes } = input;

  if (votes.length === 0) {
    const emptyConsensus = JuryConsensusSchema.parse({
      submissionId,
      projectId,
      weightedScore: 0,
      voteCount: 0,
      passed: false,
      synthesizedRevisionTicket: null,
      cleanRoomRevisionPrompt: null,
      outlierJurorIds: [],
    });
    return {
      ...emptyConsensus,
      jurorWeights: [],
      actionItems: [],
      providerUsed: 'deterministic-empty',
    };
  }

  const { jurorWeights, weightedScore, outlierJurorIds, weightedPassFraction } =
    assessJurorVotes(votes);
  const passed = weightedScore >= passThreshold && weightedPassFraction >= 0.5;

  // Prefer feedback from trusted (non-outlier) jurors; fallback to all votes if all were flagged.
  const outlierSet = new Set(outlierJurorIds);
  const trustedVotes = votes.filter((v) => !outlierSet.has(v.jurorActorId));
  const feedbackSource = trustedVotes.length > 0 ? trustedVotes : votes;

  const defects = [
    ...new Set(
      feedbackSource
        .flatMap((v) => v.structuredComments.defects)
        .map((s) => s.trim())
        .filter(Boolean)
    ),
  ];
  const requestedChanges = [
    ...new Set(
      feedbackSource
        .flatMap((v) => v.structuredComments.requestedChanges)
        .map((s) => s.trim())
        .filter(Boolean)
    ),
  ];
  const combinedFindings = [...new Set([...defects, ...requestedChanges])];
  const jurorIdsToScrub = votes.map((v) => v.jurorActorId);

  if (passed) {
    const consensus = JuryConsensusSchema.parse({
      submissionId,
      projectId,
      weightedScore,
      voteCount: votes.length,
      passed: true,
      synthesizedRevisionTicket: null,
      cleanRoomRevisionPrompt: null,
      outlierJurorIds,
    });
    return {
      ...consensus,
      jurorWeights,
      actionItems: combinedFindings.map((item) =>
        sanitizeCleanRoomText(item, jurorIdsToScrub)
      ),
      providerUsed: 'consensus-weighted',
    };
  }

  // Submission failed or requires revision: synthesize clean-room ticket + actionable prompt.
  const fallbackItems =
    combinedFindings.length > 0
      ? combinedFindings.map((f) => sanitizeCleanRoomText(f, jurorIdsToScrub))
      : [
          `Raise deliverable verification score from ${weightedScore} to >= ${passThreshold} by addressing all task acceptance criteria.`,
        ];

  const fallbackTicket = `Jury Revision Required (Weighted Score ${weightedScore}/${passThreshold}): ${fallbackItems.join('; ')}`;
  const fallbackPrompt = `Revise the deliverable in clean-room isolation to resolve these verified findings: ${fallbackItems
    .map((item, idx) => `(${idx + 1}) ${item}`)
    .join(' ')}`;

  const router =
    input.router ??
    createLLMRouterFromEnv({
      includeFallback: input.allowFallback !== false,
    });
  let synthesizedRevisionTicket = fallbackTicket;
  let cleanRoomRevisionPrompt = fallbackPrompt;
  let actionItems = fallbackItems;
  let providerUsed = 'deterministic-fallback';

  try {
    const llmRes = await router.routeAndGenerateStructured({
      schemaName: 'JurySynthesis',
      schema: LlmJurySynthesisSchema,
      temperature: 0.15,
      messages: [
        {
          role: 'system',
          content: [
            'You are the BrokerForge Jury Consensus Synthesizer.',
            'Consolidate non-outlier L1 juror defects and requested changes into a concrete, sanitized engineering revision ticket and clean-room revision prompt.',
            'NEVER reveal juror IDs, handles, or peer worker identities.',
            'Be specific and actionable so a clean-room worker or AI employee can immediately resolve every issue.',
          ].join(' '),
        },
        {
          role: 'user',
          content: JSON.stringify({
            weightedScore,
            passThreshold,
            outlierVotesDownweighted: outlierJurorIds.length,
            taskContext: input.taskPacket
              ? {
                  taskKind: input.taskPacket.taskKind,
                  title: input.taskPacket.title,
                  acceptanceCriteria: input.taskPacket.acceptanceCriteria,
                }
              : undefined,
            trustedDefects: defects,
            trustedRequestedChanges: requestedChanges,
          }),
        },
      ],
    });

    synthesizedRevisionTicket = sanitizeCleanRoomText(
      llmRes.data.synthesizedRevisionTicket,
      jurorIdsToScrub
    );
    cleanRoomRevisionPrompt = sanitizeCleanRoomText(
      llmRes.data.cleanRoomRevisionPrompt,
      jurorIdsToScrub
    );
    actionItems = llmRes.data.actionItems.map((item) =>
      sanitizeCleanRoomText(item, jurorIdsToScrub)
    );
    providerUsed = llmRes.providerId;
  } catch (err) {
    if (input.allowFallback === false) throw err;
    providerUsed = 'deterministic-fallback';
  }

  const consensus = JuryConsensusSchema.parse({
    submissionId,
    projectId,
    weightedScore,
    voteCount: votes.length,
    passed: false,
    synthesizedRevisionTicket,
    cleanRoomRevisionPrompt,
    outlierJurorIds,
  });

  return {
    ...consensus,
    jurorWeights,
    actionItems,
    providerUsed,
  };
}

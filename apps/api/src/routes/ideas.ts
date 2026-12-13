import type { FastifyInstance } from 'fastify';
import { IdeaBountyStatus, SubmitIdeaRequestSchema } from '@brokerforge/shared';
import {
  actorsRepo,
  computeTextEmbedding64,
  ideasRepo,
  ledgerRepo,
} from '@brokerforge/db';
import { assertActorScope, requireActor, requireRoles } from '../plugins/auth.js';
import { brokerAuditIdea } from '../services/aiBroker.js';

export async function registerIdeaRoutes(app: FastifyInstance): Promise<void> {
  app.post('/api/ideas', async (request, reply) => {
    const actor = requireActor(request);
    requireRoles(actor, ['ideator']);

    const rawBody = (request.body ?? {}) as Record<string, unknown>;
    const body = SubmitIdeaRequestSchema.parse({
      ...rawBody,
      ideatorId: rawBody.ideatorId ?? actor.id,
    });
    assertActorScope(request, body.ideatorId);

    const candidateText = `${body.title} ${body.problemStatement} ${body.fullDescription}`;
    const candidateEmbedding = computeTextEmbedding64(candidateText);

    const allIdeas = await ideasRepo.list();
    const vettedIdeas = allIdeas.filter(
      (i) => i.antiSpamPassed && i.bountyStatus !== 'rejected_spam' && i.bountyStatus !== 'rejected_duplicate'
    );
    const vettedIds = new Set(vettedIdeas.map((i) => i.id));

    const vectorMatches = (await ideasRepo.findSimilarByEmbedding(candidateEmbedding, 5)).filter(
      (m) => vettedIds.has(m.idea.id)
    );

    const audit = await brokerAuditIdea({
      idea: {
        ideatorId: body.ideatorId,
        title: body.title,
        problemStatement: body.problemStatement,
        fullDescription: body.fullDescription,
        domain: body.domain,
        targetAudience: body.targetAudience,
        techHints: body.techHints,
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

    let bountyStatus: IdeaBountyStatus = 'pending_audit';
    if (
      audit.maxSimilarityScore >= 0.72 ||
      (audit.semanticUniquenessScore < 60 && audit.maxSimilarityScore >= 0.5)
    ) {
      bountyStatus = 'rejected_duplicate';
    } else if (!audit.antiSpamPassed) {
      bountyStatus = 'rejected_spam';
    } else if (audit.qualifiesForInstantBounty) {
      bountyStatus = 'conditional_bounty_issued';
    }

    const unlockCostCredits =
      bountyStatus === 'conditional_bounty_issued'
        ? Math.max(25, Math.min(120, Math.round((audit.rawIdeaValuationUsd / 12) / 5) * 5))
        : 50;

    const idea = await ideasRepo.create({
      ideatorId: body.ideatorId,
      title: body.title,
      redactedSummary: audit.redactedSummary,
      fullDescription: body.fullDescription,
      problemStatement: body.problemStatement,
      domain: body.domain,
      targetAudience: body.targetAudience,
      techHints: body.techHints,
      noveltyScore: audit.noveltyScore,
      feasibilityScore: audit.feasibilityScore,
      semanticUniquenessScore: audit.semanticUniquenessScore,
      antiSpamPassed: audit.antiSpamPassed,
      auditRationale: audit.auditRationale,
      bountyStatus,
      conditionalBountyCredits:
        bountyStatus === 'conditional_bounty_issued' ? audit.conditionalBountyCredits : 0,
      rawIdeaValuationUsd: audit.rawIdeaValuationUsd,
      suggestedBuildBudgetUsd: audit.suggestedBuildBudgetUsd,
      unlockCostCredits,
      embedding: candidateEmbedding,
    });

    let bountyEntry = null;
    let updatedActor = actor;
    if (bountyStatus === 'conditional_bounty_issued' && audit.conditionalBountyCredits > 0) {
      bountyEntry = await ledgerRepo.recordEntry({
        actorId: body.ideatorId,
        entryType: 'conditional_bounty_payout',
        currency: 'CREDITS',
        deltaAmount: audit.conditionalBountyCredits,
        referenceType: 'vault_idea',
        referenceId: idea.id,
        note: `Instant conditional bounty for vetted vault idea "${idea.title}"`,
      });
      updatedActor = await actorsRepo.awardXpAndLevel(body.ideatorId, 25, 2);
    }

    const balanceCredits = await ledgerRepo.getBalance(body.ideatorId, 'CREDITS');

    return reply.code(201).send({
      idea,
      audit: { ...audit, ideaId: idea.id },
      bountyEntry,
      balanceCredits,
      actor: updatedActor,
    });
  });

  app.get('/api/ideas/mine', async (request) => {
    const actor = requireActor(request);
    requireRoles(actor, ['ideator']);

    const allIdeas = await ideasRepo.list();
    const myIdeas = allIdeas.filter((i) => i.ideatorId === actor.id);
    const [balanceCredits, balanceUsdc, ledgerEntries] = await Promise.all([
      ledgerRepo.getBalance(actor.id, 'CREDITS'),
      ledgerRepo.getBalance(actor.id, 'USDC'),
      ledgerRepo.listForActor(actor.id, 30),
    ]);

    return {
      ideas: myIdeas,
      balanceCredits,
      balanceUsdc,
      ledgerEntries,
    };
  });
}

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { IdeaBountyStatus, SubmitIdeaRequestSchema } from '@brokerforge/shared';
import {
  actorsRepo,
  ideasRepo,
  ledgerRepo,
} from '@brokerforge/db';
import { HttpError, isUuid } from '../errors.js';
import { assertActorScope, requireActor, requireRoles } from '../plugins/auth.js';
import {
  brokerAuditIdea,
  getLlmRouter,
  hasConfiguredRemoteLlmKeys,
} from '../services/aiBroker.js';
import { parseUploadedAttachments } from '../services/documents.js';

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
    const router = getLlmRouter();
    let candidateEmbedding: number[];
    try {
      candidateEmbedding = await router.embedText(candidateText);
    } catch (err) {
      if (!hasConfiguredRemoteLlmKeys()) {
        candidateEmbedding = await getLlmRouter({
          forceFallbackOnly: true,
          includeFallback: true,
        }).embedText(candidateText);
      } else {
        throw new HttpError(
          503,
          'LLM_UNAVAILABLE',
          `Embedding generation unavailable: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }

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
      candidateEmbedding,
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

  app.post('/api/ideas/extract-document', async (request) => {
    const actor = requireActor(request);
    requireRoles(actor, ['ideator']);

    const body = z
      .object({
        name: z.string().min(1).max(240),
        mimeType: z.string().min(1).max(160).default('text/plain'),
        dataBase64: z.string().max(10_000_000).optional(),
        textContent: z.string().max(250_000).optional(),
      })
      .parse(request.body ?? {});

    const bundle = await parseUploadedAttachments([body]);
    const rawText = bundle.documentTextContext
      .replace(/^--- File:[^\n]*---\n/, '')
      .trim();

    if (!rawText) {
      throw new HttpError(400, 'EMPTY_DOCUMENT', 'Could not extract readable text from uploaded file');
    }

    const lines = rawText
      .split('\n')
      .map((l) => l.replace(/^#+\s*/, '').trim())
      .filter(Boolean);
    const baseNameTitle = body.name.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ');
    const suggestedTitle = (lines[0] && lines[0].length <= 120 ? lines[0] : baseNameTitle).slice(0, 140);
    const problemStatement = (lines.slice(1, 3).join(' ') || rawText).slice(0, 400);
    const fullDescription = rawText.slice(0, 4000);

    return {
      extractedText: rawText,
      suggestedDraft: {
        title: suggestedTitle,
        problemStatement:
          problemStatement.length >= 10
            ? problemStatement
            : `${suggestedTitle} — extracted specification problem statement`,
        fullDescription:
          fullDescription.length >= 20
            ? fullDescription
            : `${suggestedTitle}\n\n${rawText}`.padEnd(25, '.'),
      },
    };
  });

  app.patch('/api/ideas/:id', async (request) => {
    const actor = requireActor(request);
    requireRoles(actor, ['ideator']);

    const { id } = request.params as { id: string };
    if (!isUuid(id)) {
      throw new HttpError(400, 'INVALID_ID', 'Idea id must be a UUID');
    }

    const existing = await ideasRepo.getById(id);
    if (!existing) {
      throw new HttpError(404, 'IDEA_NOT_FOUND', `Idea not found: ${id}`);
    }
    if (existing.ideatorId !== actor.id) {
      throw new HttpError(403, 'FORBIDDEN', 'Only the owning ideator can edit this idea');
    }
    if (
      existing.bountyStatus === 'unlocked_by_buyer' ||
      existing.bountyStatus === 'vault_locked_exclusive' ||
      existing.exclusiveBuyerId
    ) {
      throw new HttpError(
        409,
        'IDEA_LOCKED',
        'Cannot edit an idea after a buyer has unlocked or locked priority rights'
      );
    }

    const rawBody = (request.body ?? {}) as Record<string, unknown>;
    const body = SubmitIdeaRequestSchema.parse({
      ...rawBody,
      ideatorId: actor.id,
    });

    const candidateText = `${body.title} ${body.problemStatement} ${body.fullDescription}`;
    const router = getLlmRouter();
    let candidateEmbedding: number[];
    try {
      candidateEmbedding = await router.embedText(candidateText);
    } catch (err) {
      if (!hasConfiguredRemoteLlmKeys()) {
        candidateEmbedding = await getLlmRouter({
          forceFallbackOnly: true,
          includeFallback: true,
        }).embedText(candidateText);
      } else {
        throw new HttpError(
          503,
          'LLM_UNAVAILABLE',
          `Embedding generation unavailable: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }

    const allIdeas = (await ideasRepo.list()).filter((i) => i.id !== id);
    const vettedIdeas = allIdeas.filter(
      (i) => i.antiSpamPassed && i.bountyStatus !== 'rejected_spam' && i.bountyStatus !== 'rejected_duplicate'
    );
    const vettedIds = new Set(vettedIdeas.map((i) => i.id));
    const vectorMatches = (await ideasRepo.findSimilarByEmbedding(candidateEmbedding, 5)).filter(
      (m) => m.idea.id !== id && vettedIds.has(m.idea.id)
    );

    const audit = await brokerAuditIdea({
      idea: {
        ideatorId: actor.id,
        title: body.title,
        problemStatement: body.problemStatement,
        fullDescription: body.fullDescription,
        domain: body.domain,
        targetAudience: body.targetAudience,
        techHints: body.techHints,
      },
      candidateEmbedding,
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

    const updatedIdea = await ideasRepo.updateByIdeator(id, actor.id, {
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
      conditionalBountyCredits: existing.conditionalBountyCredits,
      rawIdeaValuationUsd: audit.rawIdeaValuationUsd,
      suggestedBuildBudgetUsd: audit.suggestedBuildBudgetUsd,
      unlockCostCredits,
      embedding: candidateEmbedding,
    });

    return {
      idea: updatedIdea,
      audit: { ...audit, ideaId: updatedIdea.id },
    };
  });

  app.delete('/api/ideas/:id', async (request) => {
    const actor = requireActor(request);
    requireRoles(actor, ['ideator']);

    const { id } = request.params as { id: string };
    if (!isUuid(id)) {
      throw new HttpError(400, 'INVALID_ID', 'Idea id must be a UUID');
    }

    try {
      await ideasRepo.deleteUnclaimedByIdeator(id, actor.id);
      return { deleted: true, ideaId: id };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('already unlocked')) {
        throw new HttpError(409, 'IDEA_LOCKED', msg);
      }
      throw new HttpError(404, 'IDEA_NOT_FOUND', msg);
    }
  });
}

import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  ActorPublic,
  BlindIdeaTeaserSchema,
  ChatAttachmentMeta,
  ChatReference,
  ChatReferenceSchema,
  DesiredAssetTypeSchema,
  LLMImageAttachment,
  redactIdeaToTeaser,
  sanitizeTaskToCleanRoomPacket,
} from '@brokerforge/shared';
import {
  actorsRepo,
  chatsRepo,
  ideasRepo,
  ledgerRepo,
  ossRepo,
  projectsRepo,
  submissionsRepo,
  tasksRepo,
} from '@brokerforge/db';
import { HttpError, isUuid } from '../errors.js';
import {
  brokerAuditIdea,
  brokerDiscoverAndMatch,
  brokerGenerateComparisonBenchmark,
  getLlmRouter,
  hasConfiguredRemoteLlmKeys,
} from '../services/aiBroker.js';
import {
  exportChatToDocx,
  exportChatToMarkdown,
  exportChatToPdf,
  parseUploadedAttachments,
} from '../services/documents.js';
import { getEvmHealthStatus } from '../services/settlement.js';

const IncomingAttachmentSchema = z.object({
  name: z.string().min(1).max(240),
  mimeType: z.string().min(1).max(160),
  sizeBytes: z.number().int().min(0).max(8_000_000).optional(),
  dataBase64: z.string().max(10_000_000).optional(),
  textContent: z.string().max(250_000).optional(),
});

const ChatRequestSchema = z.object({
  chatId: z.string().uuid().optional(),
  editFromMessageId: z.string().uuid().optional(),
  regenerateMessageId: z.string().uuid().optional(),
  message: z.string().min(1).max(16_000),
  history: z
    .array(
      z.object({
        role: z.enum(['user', 'assistant']),
        content: z.string(),
      })
    )
    .max(24)
    .default([]),
  attachments: z.array(IncomingAttachmentSchema).max(6).default([]),
  references: z.array(ChatReferenceSchema).max(8).default([]),
  desiredAsset: DesiredAssetTypeSchema.optional(),
  budgetUsd: z.number().min(50).max(1_000_000).optional(),
  domain: z.string().min(2).max(80).optional(),
});

const PatchChatSchema = z.object({
  title: z.string().min(1).max(180).optional(),
  pinned: z.boolean().optional(),
  enableShare: z.boolean().optional(),
});

const FeedbackSchema = z.object({
  feedback: z.enum(['up', 'down']).nullable(),
});

const ExportQuerySchema = z.object({
  format: z.enum(['pdf', 'docx', 'md']).default('pdf'),
});

const BrokerIntentEnum = z.enum([
  'discover_ideas',
  'compare_benchmark',
  'audit_idea',
  'worker_queue',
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

async function resolveSessionActor(request: { actor: ActorPublic | null }): Promise<ActorPublic> {
  if (request.actor) return request.actor;
  const allActors = await actorsRepo.list();
  const fallback = allActors.find((a) => a.roles.includes('buyer')) ?? allActors[0];
  if (!fallback) {
    throw new HttpError(404, 'ACTOR_NOT_FOUND', 'No actors available for broker session');
  }
  return fallback;
}

async function resolveReferenceContext(
  refs: ChatReference[],
  actor: ActorPublic
): Promise<{
  resolvedRefs: ChatReference[];
  contextBlock: string;
}> {
  if (refs.length === 0) {
    return { resolvedRefs: [], contextBlock: '' };
  }

  const lines: string[] = [];
  const resolvedRefs: ChatReference[] = [];

  for (const ref of refs) {
    if (ref.kind === 'idea') {
      const idea = await ideasRepo.getById(ref.id);
      if (!idea) continue;
      const unlockedByOwner =
        idea.ideatorId === actor.id || idea.exclusiveBuyerId === actor.id;
      const teaser = redactIdeaToTeaser(idea, 85);
      resolvedRefs.push({
        kind: 'idea',
        id: idea.id,
        label: unlockedByOwner ? idea.title : `Blind Idea #${idea.id.slice(0, 6)} (${idea.domain})`,
        sublabel: `${idea.domain.toUpperCase()} · Unlock ${idea.unlockCostCredits} Cr`,
        href: unlockedByOwner ? '/ideator' : '/buyer',
      });
      lines.push(
        unlockedByOwner
          ? `[Ref Idea ${idea.id}] Title="${idea.title}", Domain=${idea.domain}, Valuation=$${idea.rawIdeaValuationUsd}, Build~$${idea.suggestedBuildBudgetUsd}, Problem="${idea.problemStatement}", Spec="${idea.fullDescription.slice(0, 500)}"`
          : `[Ref Blind Idea ${idea.id}] Domain=${idea.domain}, UnlockCost=${teaser.unlockCostCredits} Cr, RawPrice=$${teaser.estimatedRawPriceUsd}, BuildBudget~$${teaser.estimatedBuildBudgetUsd}, Teaser="${teaser.redactedTeaser}"`
      );
    } else if (ref.kind === 'project') {
      const project = await projectsRepo.getById(ref.id);
      if (!project || project.buyerId !== actor.id) continue;
      resolvedRefs.push({
        kind: 'project',
        id: project.id,
        label: project.title,
        sublabel: `${project.status.toUpperCase()} · $${project.budgetUsd}`,
        href: '/buyer',
      });
      lines.push(
        `[Ref Project ${project.id}] Title="${project.title}", Status=${project.status}, Asset=${project.desiredAsset}, Domain=${project.domain}, Budget=$${project.budgetUsd}, Goal="${project.buyerGoal}"`
      );
    } else if (ref.kind === 'task') {
      const task = await tasksRepo.getById(ref.id);
      if (!task) continue;
      const packet = sanitizeTaskToCleanRoomPacket(task);
      resolvedRefs.push({
        kind: 'task',
        id: packet.id,
        label: packet.title,
        sublabel: `${packet.taskKind.toUpperCase()} · ${packet.requiredLevel} · $${packet.bountyUsdc}`,
        href: '/worker',
      });
      lines.push(
        `[Ref Clean-Room Task ${packet.id}] Kind=${packet.taskKind}, Required=${packet.requiredLevel}, Bounty=$${packet.bountyUsdc}, Title="${packet.title}", Objective="${packet.objective}"`
      );
    } else if (ref.kind === 'oss_ticket') {
      const tickets = await ossRepo.listTickets();
      const ticket = tickets.find((t) => t.id === ref.id);
      if (!ticket) continue;
      resolvedRefs.push({
        kind: 'oss_ticket',
        id: ticket.id,
        label: ticket.title,
        sublabel: `OSS · ${ticket.status.toUpperCase()} · +${ticket.xpReward} XP`,
        href: '/jury',
      });
      lines.push(
        `[Ref OSS Ticket ${ticket.id}] Status=${ticket.status}, XP=+${ticket.xpReward}, Title="${ticket.title}", Description="${ticket.description}"`
      );
    }
  }

  return {
    resolvedRefs,
    contextBlock: lines.length > 0 ? `Referenced Platform Entities:\n${lines.join('\n')}` : '',
  };
}

function deriveChatTitle(message: string, attachments: ChatAttachmentMeta[]): string {
  const clean = message.replace(/\s+/g, ' ').trim();
  if (clean.length >= 3) {
    return clean.length > 56 ? `${clean.slice(0, 53)}...` : clean;
  }
  if (attachments.length > 0) {
    return `Files: ${attachments[0].name}`.slice(0, 56);
  }
  return 'New AI Broker Chat';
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
      (i) =>
        i.antiSpamPassed &&
        i.bountyStatus !== 'rejected_spam' &&
        i.bountyStatus !== 'rejected_duplicate'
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

  app.get('/api/broker/references', async (request) => {
    const actor = await resolveSessionActor(request);
    const q = ((request.query as { q?: string } | undefined)?.q ?? '').trim().toLowerCase();

    const [allIdeas, myProjects, openPackets, ossTickets] = await Promise.all([
      ideasRepo.list(),
      projectsRepo.list(actor.id),
      tasksRepo.listOpenCleanRoomPackets(),
      ossRepo.listTickets(),
    ]);

    const items: ChatReference[] = [];

    for (const idea of allIdeas.filter(
      (i) =>
        i.antiSpamPassed &&
        i.bountyStatus !== 'rejected_spam' &&
        i.bountyStatus !== 'rejected_duplicate'
    )) {
      const ownedOrUnlocked =
        idea.ideatorId === actor.id || idea.exclusiveBuyerId === actor.id;
      const label = ownedOrUnlocked
        ? idea.title
        : `[Blind ${idea.domain.toUpperCase()}] ${idea.redactedSummary.slice(0, 68)}${
            idea.redactedSummary.length > 68 ? '...' : ''
          }`;
      const sublabel = `${idea.domain} · ${idea.unlockCostCredits} Cr unlock · Est $${idea.rawIdeaValuationUsd}`;
      if (!q || label.toLowerCase().includes(q) || sublabel.toLowerCase().includes(q)) {
        items.push({
          kind: 'idea',
          id: idea.id,
          label,
          sublabel,
          href: ownedOrUnlocked ? '/ideator' : '/buyer',
        });
      }
      if (items.length >= 14) break;
    }

    for (const p of myProjects) {
      if (!q || p.title.toLowerCase().includes(q) || p.domain.toLowerCase().includes(q)) {
        items.push({
          kind: 'project',
          id: p.id,
          label: p.title,
          sublabel: `Project · ${p.status} · $${p.budgetUsd}`,
          href: '/buyer',
        });
      }
    }

    for (const t of openPackets.slice(0, 10)) {
      if (!q || t.title.toLowerCase().includes(q) || t.taskKind.toLowerCase().includes(q)) {
        items.push({
          kind: 'task',
          id: t.id,
          label: t.title,
          sublabel: `Packet · ${t.taskKind} · ${t.requiredLevel} · $${t.bountyUsdc}`,
          href: '/worker',
        });
      }
    }

    for (const o of ossTickets.slice(0, 8)) {
      if (!q || o.title.toLowerCase().includes(q)) {
        items.push({
          kind: 'oss_ticket',
          id: o.id,
          label: o.title,
          sublabel: `OSS · ${o.status} · +${o.xpReward} XP`,
          href: '/jury',
        });
      }
    }

    return { references: items.slice(0, 30) };
  });

  app.get('/api/broker/chats', async (request) => {
    const actor = await resolveSessionActor(request);
    const q = (request.query as { q?: string } | undefined)?.q;
    const chats = await chatsRepo.listByActor(actor.id, q);
    return { chats, actorId: actor.id };
  });

  app.post('/api/broker/chats', async (request, reply) => {
    const actor = await resolveSessionActor(request);
    const body = z
      .object({
        title: z.string().min(1).max(180).optional(),
      })
      .parse(request.body ?? {});
    const chat = await chatsRepo.create({
      actorId: actor.id,
      title: body.title ?? 'New AI Broker Chat',
    });
    return reply.code(201).send({ chat, messages: [] });
  });

  app.get('/api/broker/chats/:id', async (request) => {
    const actor = await resolveSessionActor(request);
    const { id } = request.params as { id: string };
    if (!isUuid(id)) {
      throw new HttpError(400, 'INVALID_ID', 'Chat id must be a UUID');
    }
    const chat = await chatsRepo.getById(id);
    if (!chat || chat.actorId !== actor.id) {
      throw new HttpError(404, 'CHAT_NOT_FOUND', `Chat thread not found: ${id}`);
    }
    const messages = await chatsRepo.listMessages(id);
    return { chat, messages };
  });

  app.patch('/api/broker/chats/:id', async (request) => {
    const actor = await resolveSessionActor(request);
    const { id } = request.params as { id: string };
    if (!isUuid(id)) {
      throw new HttpError(400, 'INVALID_ID', 'Chat id must be a UUID');
    }
    const existing = await chatsRepo.getById(id);
    if (!existing || existing.actorId !== actor.id) {
      throw new HttpError(404, 'CHAT_NOT_FOUND', `Chat thread not found: ${id}`);
    }
    const body = PatchChatSchema.parse(request.body ?? {});
    const nextShareToken =
      body.enableShare === undefined
        ? undefined
        : body.enableShare
          ? existing.shareToken ?? crypto.randomBytes(12).toString('hex')
          : null;

    const updated = await chatsRepo.update(id, {
      title: body.title,
      pinned: body.pinned,
      shareToken: nextShareToken,
    });
    return { chat: updated };
  });

  app.delete('/api/broker/chats/:id', async (request) => {
    const actor = await resolveSessionActor(request);
    const { id } = request.params as { id: string };
    if (!isUuid(id)) {
      throw new HttpError(400, 'INVALID_ID', 'Chat id must be a UUID');
    }
    const existing = await chatsRepo.getById(id);
    if (!existing || existing.actorId !== actor.id) {
      throw new HttpError(404, 'CHAT_NOT_FOUND', `Chat thread not found: ${id}`);
    }
    await chatsRepo.delete(id);
    return { deleted: true, chatId: id };
  });

  app.get('/api/broker/share/:shareToken', async (request) => {
    const { shareToken } = request.params as { shareToken: string };
    if (!shareToken || shareToken.length < 8) {
      throw new HttpError(400, 'INVALID_SHARE_TOKEN', 'Invalid share token');
    }
    const chat = await chatsRepo.getByShareToken(shareToken);
    if (!chat) {
      throw new HttpError(404, 'SHARE_NOT_FOUND', 'Shared chat thread not found or revoked');
    }
    const [messages, owner] = await Promise.all([
      chatsRepo.listMessages(chat.id),
      actorsRepo.getById(chat.actorId),
    ]);
    return {
      chat,
      ownerDisplayName: owner?.displayName ?? 'BrokerForge User',
      messages,
    };
  });

  app.post('/api/broker/messages/:id/feedback', async (request) => {
    const actor = await resolveSessionActor(request);
    const { id } = request.params as { id: string };
    if (!isUuid(id)) {
      throw new HttpError(400, 'INVALID_ID', 'Message id must be a UUID');
    }
    const msg = await chatsRepo.getMessageById(id);
    if (!msg) {
      throw new HttpError(404, 'MESSAGE_NOT_FOUND', `Message not found: ${id}`);
    }
    const chat = await chatsRepo.getById(msg.chatId);
    if (!chat || chat.actorId !== actor.id) {
      throw new HttpError(403, 'FORBIDDEN', 'Message belongs to another actor');
    }
    const body = FeedbackSchema.parse(request.body ?? {});
    const updated = await chatsRepo.setMessageFeedback(id, body.feedback);
    return { message: updated };
  });

  const handleExport = async (
    request: { params: unknown; query: unknown; body?: unknown; actor: ActorPublic | null },
    reply: { header: (k: string, v: string) => unknown; send: (buf: Buffer | string) => unknown }
  ) => {
    const actor = await resolveSessionActor(request);
    const { id } = request.params as { id: string };
    if (!isUuid(id)) {
      throw new HttpError(400, 'INVALID_ID', 'Chat id must be a UUID');
    }
    const chat = await chatsRepo.getById(id);
    if (!chat || chat.actorId !== actor.id) {
      throw new HttpError(404, 'CHAT_NOT_FOUND', `Chat thread not found: ${id}`);
    }
    const queryParsed = ExportQuerySchema.parse({
      ...(request.query as Record<string, unknown> | undefined),
      ...(request.body && typeof request.body === 'object'
        ? (request.body as Record<string, unknown>)
        : {}),
    });
    const messages = await chatsRepo.listMessages(id);
    const safeSlug =
      chat.title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 48) || 'brokerforge-chat';
    const actorLabel = `${actor.displayName} (${actor.level})`;

    if (queryParsed.format === 'md') {
      const md = exportChatToMarkdown(chat, messages, actorLabel);
      reply.header('Content-Type', 'text/markdown; charset=utf-8');
      reply.header('Content-Disposition', `attachment; filename="${safeSlug}.md"`);
      return reply.send(md);
    }

    if (queryParsed.format === 'docx') {
      const docxBuf = await exportChatToDocx(chat, messages, actorLabel);
      reply.header(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
      );
      reply.header('Content-Disposition', `attachment; filename="${safeSlug}.docx"`);
      return reply.send(docxBuf);
    }

    const pdfBuf = await exportChatToPdf(chat, messages, actorLabel);
    reply.header('Content-Type', 'application/pdf');
    reply.header('Content-Disposition', `attachment; filename="${safeSlug}.pdf"`);
    return reply.send(pdfBuf);
  };

  app.get('/api/broker/chats/:id/export', async (request, reply) => handleExport(request, reply));
  app.post('/api/broker/chats/:id/export', async (request, reply) => handleExport(request, reply));

  app.post('/api/broker/chat', async (request) => {
    const body = ChatRequestSchema.parse(request.body ?? {});
    const actor = await resolveSessionActor(request);

    // Ensure or create persistent chat thread
    let chat = body.chatId ? await chatsRepo.getById(body.chatId) : null;
    if (body.chatId && (!chat || chat.actorId !== actor.id)) {
      throw new HttpError(404, 'CHAT_NOT_FOUND', `Chat thread not found: ${body.chatId}`);
    }

    let attachmentBundle;
    try {
      attachmentBundle = await parseUploadedAttachments(body.attachments);
    } catch (err) {
      throw new HttpError(
        400,
        'INVALID_ATTACHMENT',
        err instanceof Error ? err.message : 'Failed to parse attached file'
      );
    }

    let effectivePromptText = body.message;
    let effectiveAttachmentsMeta: ChatAttachmentMeta[] = attachmentBundle.metas;
    let effectiveReferencesInput: ChatReference[] = body.references;
    let isEditedTurn = false;

    if (chat && body.regenerateMessageId) {
      const existingMsgs = await chatsRepo.listMessages(chat.id);
      const targetIdx = existingMsgs.findIndex((m) => m.id === body.regenerateMessageId);
      if (targetIdx < 0) {
        throw new HttpError(404, 'MESSAGE_NOT_FOUND', 'Target message to regenerate not found');
      }
      const targetMsg = existingMsgs[targetIdx];
      let userMsgToReuse = targetMsg.role === 'user' ? targetMsg : null;
      if (!userMsgToReuse) {
        for (let i = targetIdx - 1; i >= 0; i--) {
          if (existingMsgs[i].role === 'user') {
            userMsgToReuse = existingMsgs[i];
            break;
          }
        }
      }
      if (!userMsgToReuse) {
        throw new HttpError(400, 'REGENERATE_ERROR', 'No user turn found to regenerate from');
      }
      effectivePromptText = userMsgToReuse.content;
      if (effectiveAttachmentsMeta.length === 0) {
        effectiveAttachmentsMeta = userMsgToReuse.attachments;
      }
      if (effectiveReferencesInput.length === 0) {
        effectiveReferencesInput = userMsgToReuse.references;
      }
      // Keep userMsgToReuse intact, delete assistant turn and everything after it
      await chatsRepo.truncateFromSeq(chat.id, userMsgToReuse.seq + 1);
    } else if (chat && body.editFromMessageId) {
      const targetMsg = await chatsRepo.getMessageById(body.editFromMessageId);
      if (!targetMsg || targetMsg.chatId !== chat.id || targetMsg.role !== 'user') {
        throw new HttpError(
          404,
          'MESSAGE_NOT_FOUND',
          'Editable user message not found in this chat thread'
        );
      }
      await chatsRepo.truncateFromSeq(chat.id, targetMsg.seq);
      isEditedTurn = true;
    }

    if (!chat) {
      chat = await chatsRepo.create({
        actorId: actor.id,
        title: deriveChatTitle(effectivePromptText, effectiveAttachmentsMeta),
      });
    }

    const { resolvedRefs, contextBlock: refsContext } = await resolveReferenceContext(
      effectiveReferencesInput,
      actor
    );

    const dbHistory = await chatsRepo.listMessages(chat.id);
    const historyForLlm =
      dbHistory.length > 0
        ? dbHistory.slice(-10).map((m) => ({ role: m.role, content: m.content }))
        : body.history.slice(-8);

    const enrichedUserPrompt = [
      effectivePromptText,
      attachmentBundle.documentTextContext,
      refsContext,
    ]
      .filter(Boolean)
      .join('\n\n');

    // Persist user message (unless regenerate reused existing user turn)
    let savedUserMsg =
      body.regenerateMessageId && !isEditedTurn
        ? [...dbHistory].reverse().find((m) => m.role === 'user') ?? null
        : null;
    if (!savedUserMsg) {
      savedUserMsg = await chatsRepo.appendMessage({
        chatId: chat.id,
        role: 'user',
        content: effectivePromptText,
        attachments: effectiveAttachmentsMeta,
        references: resolvedRefs,
        editedAt: isEditedTurn ? new Date().toISOString() : null,
      });
    }

    const router = getLlmRouter();
    const imagesForLlm: LLMImageAttachment[] = attachmentBundle.imagesForLlm;

    let classified: z.infer<typeof ClassifiedIntentSchema>;
    let providerUsed: string;

    try {
      const historySnippet = historyForLlm
        .slice(-6)
        .map((h) => `${h.role.toUpperCase()}: ${h.content}`)
        .join('\n');

      const llmRes = await router.routeAndGenerateStructured({
        schemaName: 'BrokerChatIntent',
        schema: ClassifiedIntentSchema as unknown as z.ZodType<
          z.infer<typeof ClassifiedIntentSchema>
        >,
        temperature: 0.2,
        maxTokens: 700,
        attachments: imagesForLlm,
        messages: [
          {
            role: 'system',
            content: [
              'You are the Proactive AI Broker of BrokerForge (an API-first clean-room software execution marketplace).',
              'Note currency distinction: Broker Credits unlock blind ideas (25-120 Credits; 1 USDC = 10 Credits), while USD is the product/idea valuation or build budget ($500-$50,000+). Do not treat "credits budget" as USD build budget.',
              'Classify the user message into ONE intent:',
              '- discover_ideas: user wants to find, match, commission, or buy an idea or software product.',
              '- compare_benchmark: user asks about cost, pricing, Upwork vs Cursor vs BrokerForge comparison.',
              '- audit_idea: user pitches or submits a raw software idea (or uploaded spec document/screenshot) to check novelty/feasibility/bounty.',
              '- worker_queue: user asks for open clean-room tasks, bounties, L1 jury queue, or OSS proving ground tickets.',
              '- general_qa: general questions, analyzing uploaded files/images, or discussing referenced platform objects.',
              'Return valid JSON matching the schema. Keep replyText concise, direct, and grounded in provided files/references.',
            ].join(' '),
          },
          {
            role: 'user',
            content: [
              `Active actor: ${actor.displayName} (${actor.level}, roles: ${actor.roles.join(',')}, kind: ${actor.actorKind})`,
              historySnippet ? `Recent conversation:\n${historySnippet}` : '',
              `User input:\n${enrichedUserPrompt}`,
            ]
              .filter(Boolean)
              .join('\n\n'),
          },
        ],
      });

      classified = llmRes.data;
      providerUsed = llmRes.providerId;
    } catch (err) {
      throw new HttpError(
        503,
        'LLM_UNAVAILABLE',
        `AI Broker intent classification failed: ${err instanceof Error ? err.message : String(err)}`
      );
    }

    const effectiveDomain = body.domain ?? classified.domain;
    const effectiveBudget = body.budgetUsd ?? classified.budgetUsd;
    const effectiveAsset = body.desiredAsset ?? classified.desiredAsset;

    let replyText = classified.replyText;
    let intent: z.infer<typeof BrokerIntentEnum> = classified.intent;
    let payload: Record<string, unknown> = {};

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
        if (idea.exclusiveBuyerId && idea.exclusiveBuyerId !== actor.id) {
          return false;
        }
        return true;
      });

      const discovery = await brokerDiscoverAndMatch({
        request: {
          buyerId: actor.id,
          goal: classified.goal || enrichedUserPrompt.slice(0, 600),
          budgetUsd: effectiveBudget,
          timelineDays: 10,
          domain: effectiveDomain,
          desiredAsset: effectiveAsset,
        },
        vaultIdeas: eligible,
        limit: 4,
      });

      const ideaMap = new Map(eligible.map((i) => [i.id, i]));
      const teasers = discovery.matches.map((m) => {
        const orig = ideaMap.get(m.ideaId);
        return BlindIdeaTeaserSchema.parse(orig ? redactIdeaToTeaser(orig, m.fitScore) : m);
      });

      const matchRefs: ChatReference[] = teasers.map((t) => ({
        kind: 'idea',
        id: t.ideaId,
        label: `[Blind ${t.domain.toUpperCase()}] Fit ${t.fitScore.toFixed(0)}%`,
        sublabel: `${t.unlockCostCredits} Cr unlock · Est $${t.estimatedRawPriceUsd}`,
        href: '/buyer',
      }));

      replyText = discovery.discoverySummary || classified.replyText;
      providerUsed = discovery.providerUsed || providerUsed;
      payload = {
        teasers,
        desiredAsset: effectiveAsset,
        budgetUsd: effectiveBudget,
        domain: effectiveDomain,
        citations: [...resolvedRefs, ...matchRefs],
      };
    } else if (classified.intent === 'compare_benchmark') {
      const benchmark = await brokerGenerateComparisonBenchmark({
        budgetUsd: Math.max(100, effectiveBudget),
        domain: effectiveDomain,
        productTier: classified.productTier,
      });
      replyText = benchmark.recommendationSummary.replace(/\*\*/g, '') || classified.replyText;
      payload = { benchmark, citations: resolvedRefs };
    } else if (classified.intent === 'audit_idea') {
      const title = classified.ideaTitle || effectivePromptText.slice(0, 72);
      const problemStatement =
        classified.ideaProblem ||
        `Solves ${effectivePromptText.slice(0, 140)} with verifiable engineering execution.`;
      const fullDescription =
        classified.ideaDescription ||
        `${enrichedUserPrompt.slice(0, 1200)} — architected as isolated clean-room modules with automated QA, telemetry schema, and cryptographic IP provenance.`;

      const allIdeas = await ideasRepo.list();
      const vettedIdeas = allIdeas.filter(
        (i) =>
          i.antiSpamPassed &&
          i.bountyStatus !== 'rejected_spam' &&
          i.bountyStatus !== 'rejected_duplicate'
      );
      const vettedIds = new Set(vettedIdeas.map((i) => i.id));
      const candidateText = `${title} ${problemStatement} ${fullDescription}`;

      let emb: number[];
      try {
        emb = await router.embedText(candidateText);
      } catch (err) {
        if (!hasConfiguredRemoteLlmKeys()) {
          emb = await getLlmRouter({
            forceFallbackOnly: true,
            includeFallback: true,
          }).embedText(candidateText);
        } else {
          throw new HttpError(
            503,
            'LLM_UNAVAILABLE',
            `AI Broker embedding lookup failed: ${err instanceof Error ? err.message : String(err)}`
          );
        }
      }

      const vectorMatches = (await ideasRepo.findSimilarByEmbedding(emb, 5)).filter((m) =>
        vettedIds.has(m.idea.id)
      );

      const audit = await brokerAuditIdea({
        idea: {
          ideatorId: actor.id,
          title,
          problemStatement,
          fullDescription,
          domain: effectiveDomain,
          targetAudience: `${effectiveDomain} engineering and operations teams`,
          techHints: ['TypeScript', 'PostgreSQL', 'Clean-Room API'],
        },
        candidateEmbedding: emb,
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

      const auditRefs: ChatReference[] = [...resolvedRefs];
      if (audit.closestExistingIdeaId) {
        auditRefs.push({
          kind: 'idea',
          id: audit.closestExistingIdeaId,
          label: `Closest Vault Match (${(audit.maxSimilarityScore * 100).toFixed(0)}% sim)`,
          href: '/buyer',
        });
      }

      replyText = `${audit.auditRationale} (Novelty ${audit.noveltyScore}/100 · Feasibility ${audit.feasibilityScore}/100 · Uniqueness ${audit.semanticUniquenessScore}/100).`;
      providerUsed = audit.providerUsed || providerUsed;
      payload = {
        audit,
        draftIdea: {
          title,
          problemStatement,
          fullDescription,
          domain: effectiveDomain,
          targetAudience: `${effectiveDomain} engineering and operations teams`,
          techHints: ['TypeScript', 'PostgreSQL', 'Clean-Room API'],
        },
        citations: auditRefs,
      };
    } else if (classified.intent === 'worker_queue') {
      const level = actor.level;
      const levelNum = actor.levelNumber;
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
      const taskRefs: ChatReference[] = claimable.map((t) => ({
        kind: 'task',
        id: t.id,
        label: t.title,
        sublabel: `${t.taskKind.toUpperCase()} · ${t.requiredLevel} · $${t.bountyUsdc}`,
        href: '/worker',
      }));

      replyText =
        levelNum < 2
          ? `Account is at ${level} (${actor.xp}/100 XP). Paid L2+ packets are gated until L2—here are open L1 Jury (${juryQueue.length}) and AI-maintained OSS tickets (+XP) to level up.`
          : `Found ${claimable.length} clean-room packet(s) available up to ${level} (peer identities redacted).`;
      payload = {
        actorLevel: level,
        actorXp: actor.xp,
        unlockedPaidTasks: levelNum >= 2,
        tasks: claimable,
        ossTickets: openOss,
        juryQueueCount: juryQueue.length,
        citations: [...resolvedRefs, ...taskRefs],
      };
    } else {
      // general_qa — ground response in live platform state + files/images + references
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

      try {
        const gen = await router.routeAndGenerate({
          temperature: 0.3,
          maxTokens: 700,
          attachments: imagesForLlm,
          messages: [
            {
              role: 'system',
              content: [
                'You are the BrokerForge AI Broker assistant.',
                'Answer clearly using clean Markdown (short headings/lists/code when helpful).',
                `Live state: ${stats.vaultIdeasCount} vetted ideas in Blind Vault, ${stats.openTasksCount} open clean-room task packets, ${stats.juryQueueCount} items in L1 Jury queue, EVM ${stats.evmConnected ? `connected on chain ${stats.chainId}` : 'offchain mode'}.`,
                'Ground your answer directly in any attached files, images, conversation history, or referenced BrokerForge entities provided.',
              ].join(' '),
            },
            ...historyForLlm.slice(-6),
            { role: 'user', content: enrichedUserPrompt },
          ],
        });
        if (!gen.text.trim()) {
          throw new Error('Empty response returned by LLM provider');
        }
        replyText = gen.text.trim();
        providerUsed = gen.providerId;
        payload = { stats, citations: resolvedRefs };
      } catch (err) {
        throw new HttpError(
          503,
          'LLM_UNAVAILABLE',
          `AI Broker general Q&A unavailable: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }

    const savedAssistantMsg = await chatsRepo.appendMessage({
      chatId: chat.id,
      role: 'assistant',
      content: replyText,
      providerUsed,
      intent,
      references: (payload.citations as ChatReference[] | undefined) ?? resolvedRefs,
      payload,
    });

    const refreshedChat = (await chatsRepo.getById(chat.id)) ?? chat;
    const allMessages = await chatsRepo.listMessages(chat.id);

    return {
      chatId: chat.id,
      userMessageId: savedUserMsg.id,
      assistantMessageId: savedAssistantMsg.id,
      chat: refreshedChat,
      messages: allMessages,
      reply: replyText,
      intent,
      providerUsed,
      payload,
    };
  });
}

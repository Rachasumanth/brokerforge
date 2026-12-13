'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import type {
  BlindIdeaTeaser,
  CleanRoomTaskPacket,
  ComparisonBenchmark,
  E2ESimulationEvent,
  IdeaAuditResult,
  OssTicket,
  VaultIdea,
} from '@brokerforge/shared';
import {
  ArrowRight,
  ArrowUp,
  Bot,
  Check,
  CheckCircle2,
  Coins,
  Cpu,
  Lock,
  Play,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Unlock,
} from 'lucide-react';
import { useApp } from '@/components/AppContext';
import {
  api,
  BrokerChatResponse,
  E2ESimulationRunResponse,
  SettleProjectResponse,
} from '@/lib/api';
import { Badge, ErrorBanner, HashPill, LoadingInline, ScoreBar, cn } from '@/components/ui/Primitives';

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  providerUsed?: string;
  intent?: BrokerChatResponse['intent'];
  payload?: BrokerChatResponse['payload'];
}

const STARTER_PROMPTS = [
  {
    label: 'Match a hidden vault idea',
    prompt: 'Find a blind-matched vault idea for a $3,000 devtools webhook product',
  },
  {
    label: 'Compare cost vs Upwork & Cursor',
    prompt: 'Compare BrokerForge vs Upwork vs Cursor for $3,500 fintech MVP',
  },
  {
    label: 'Audit a raw startup idea',
    prompt:
      'Audit my idea: Automated eBPF runtime compliance drift collector that snapshots container digests for SOC2 audits',
  },
  {
    label: 'Check clean-room tasks or L1 queue',
    prompt: 'Show open clean-room tasks and proving ground status for my account',
  },
];

export default function AiBrokerChatHome() {
  const { actors, activeActor, setActiveActorId, getAuthForActor, refreshActors } = useApp();
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState<string>('');
  const [sending, setSending] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  // Inline action states inside chat cards
  const [unlockedByIdeaId, setUnlockedByIdeaId] = useState<
    Record<string, { idea: VaultIdea; projectId?: string; commissioned?: boolean; settled?: SettleProjectResponse }>
  >({});
  const [busyActionId, setBusyActionId] = useState<string | null>(null);
  const [claimedTaskIds, setClaimedTaskIds] = useState<Record<string, boolean>>({});
  const [savedIdeaMap, setSavedIdeaMap] = useState<Record<string, VaultIdea>>({});

  // Inline E2E SSE stream state
  const [simRunning, setSimRunning] = useState<boolean>(false);
  const [simEvents, setSimEvents] = useState<E2ESimulationEvent[]>([]);
  const [simResult, setSimResult] = useState<E2ESimulationRunResponse | null>(null);

  const endRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (messages.length > 0 || simEvents.length > 0) {
      endRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages.length, simEvents.length]);

  const sendMessage = async (textRaw?: string) => {
    const text = (textRaw ?? input).trim();
    if (!text || sending) return;

    setError(null);
    if (!textRaw) setInput('');

    const userMsg: ChatMessage = {
      id: `u_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      role: 'user',
      content: text,
    };
    const nextHistory = [...messages, userMsg];
    setMessages(nextHistory);
    setSending(true);

    try {
      const res = await api.chatWithBroker(
        {
          message: text,
          history: nextHistory.slice(-8).map((m) => ({ role: m.role, content: m.content })),
        },
        getAuthForActor(activeActor?.id)
      );

      const botMsg: ChatMessage = {
        id: `a_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        role: 'assistant',
        content: res.reply,
        providerUsed: res.providerUsed,
        intent: res.intent,
        payload: res.payload,
      };
      setMessages((prev) => [...prev, botMsg]);

      if (res.intent === 'run_e2e_sim' && res.payload.simConfig) {
        void runInlineSimulation(res.payload.simConfig);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'AI Broker failed to respond');
    } finally {
      setSending(false);
    }
  };

  const runInlineSimulation = async (cfg = { domain: 'fintech', budgetUsd: 2400, useEvm: true }) => {
    if (simRunning) return;
    setSimRunning(true);
    setSimEvents([]);
    setSimResult(null);
    setError(null);
    try {
      const result = await api.streamE2ESimulation(
        cfg,
        (ev) => {
          setSimEvents((prev) => {
            const idx = prev.findIndex((p) => p.step === ev.step && p.stage === ev.stage);
            if (idx >= 0) {
              const copy = [...prev];
              copy[idx] = ev;
              return copy;
            }
            return [...prev, ev];
          });
        },
        getAuthForActor(activeActor?.id)
      );
      setSimResult(result);
      if (result.events?.length) setSimEvents(result.events);
      await refreshActors();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'E2E simulation failed');
    } finally {
      setSimRunning(false);
    }
  };

  const resolveBuyerActor = () => {
    if (activeActor?.roles.includes('buyer')) return activeActor;
    return actors.find((a) => a.roles.includes('buyer')) ?? null;
  };

  const resolveIdeatorActor = () => {
    if (activeActor?.roles.includes('ideator')) return activeActor;
    return actors.find((a) => a.roles.includes('ideator')) ?? null;
  };

  const handleUnlockInChat = async (
    teaser: BlindIdeaTeaser,
    desiredAsset: 'raw_idea' | 'polished_product' = 'polished_product',
    budgetUsd = 2800
  ) => {
    const buyer = resolveBuyerActor();
    if (!buyer) return;
    setBusyActionId(`unlock:${teaser.ideaId}`);
    setError(null);
    try {
      if (activeActor?.id !== buyer.id) setActiveActorId(buyer.id);
      const res = await api.unlockIdea(
        {
          buyerId: buyer.id,
          ideaId: teaser.ideaId,
          exclusiveLock: true,
          desiredAsset,
          budgetUsd,
          timelineDays: 10,
        },
        getAuthForActor(buyer.id)
      );
      setUnlockedByIdeaId((prev) => ({
        ...prev,
        [teaser.ideaId]: { idea: res.idea, projectId: res.project?.id },
      }));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to unlock idea');
    } finally {
      setBusyActionId(null);
    }
  };

  const handleCommissionInChat = async (ideaId: string, projectId: string) => {
    const buyer = resolveBuyerActor();
    if (!buyer) return;
    setBusyActionId(`commission:${projectId}`);
    setError(null);
    try {
      await api.commissionProject(projectId, {}, getAuthForActor(buyer.id));
      setUnlockedByIdeaId((prev) => ({
        ...prev,
        [ideaId]: { ...prev[ideaId], commissioned: true },
      }));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to commission project');
    } finally {
      setBusyActionId(null);
    }
  };

  const handleSettleInChat = async (ideaId: string, projectId: string) => {
    const buyer = resolveBuyerActor();
    if (!buyer) return;
    setBusyActionId(`settle:${projectId}`);
    setError(null);
    try {
      const settled = await api.settleProject(projectId, { useEvm: true }, getAuthForActor(buyer.id));
      setUnlockedByIdeaId((prev) => ({
        ...prev,
        [ideaId]: { ...prev[ideaId], settled },
      }));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Settlement failed');
    } finally {
      setBusyActionId(null);
    }
  };

  const handleSaveAuditedIdea = async (
    msgId: string,
    draft: NonNullable<BrokerChatResponse['payload']['draftIdea']>
  ) => {
    const ideator = resolveIdeatorActor();
    if (!ideator) return;
    setBusyActionId(`save:${msgId}`);
    setError(null);
    try {
      if (activeActor?.id !== ideator.id) setActiveActorId(ideator.id);
      const res = await api.submitIdea(
        {
          ideatorId: ideator.id,
          ...draft,
        },
        getAuthForActor(ideator.id)
      );
      setSavedIdeaMap((prev) => ({ ...prev, [msgId]: res.idea }));
      await refreshActors();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save idea to vault');
    } finally {
      setBusyActionId(null);
    }
  };

  const handleClaimTaskInChat = async (taskId: string) => {
    if (!activeActor) return;
    setBusyActionId(`claim:${taskId}`);
    setError(null);
    try {
      await api.claimTask(taskId, getAuthForActor(activeActor.id));
      setClaimedTaskIds((prev) => ({ ...prev, [taskId]: true }));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not claim packet');
    } finally {
      setBusyActionId(null);
    }
  };

  return (
    <div className="mx-auto flex min-h-[calc(100vh-11rem)] max-w-3xl flex-col justify-between gap-8">
      {/* Message Thread or Spacious Welcome */}
      <div className="flex-1 space-y-8">
        {messages.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-4 text-center sm:py-10">
            <div className="mb-5 flex h-12 w-12 items-center justify-center rounded-2xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-[#111113]">
              <Bot className="h-5 w-5 text-zinc-900 dark:text-zinc-100" />
            </div>
            <h1 className="text-2xl font-semibold tracking-tight text-zinc-900 sm:text-[30px] dark:text-zinc-50">
              BrokerForge AI Broker
            </h1>
            <p className="mt-2.5 max-w-lg text-sm leading-relaxed text-zinc-500 dark:text-zinc-400">
              Ask to discover vaulted specs, audit a raw idea, benchmark delivery costs, or dispatch clean-room build packets.
            </p>

            {/* 2x2 Bento Starter Cards — wide gap-4 & compact mobile height so all starters breathe above composer */}
            <div className="mt-6 grid w-full gap-3 text-left sm:mt-10 sm:grid-cols-2 sm:gap-4">
              {STARTER_PROMPTS.map((item) => (
                <button
                  key={item.label}
                  type="button"
                  onClick={() => sendMessage(item.prompt)}
                  className="group rounded-2xl border border-zinc-200/90 bg-white p-4 transition hover:border-zinc-300 hover:bg-zinc-50 sm:p-5 dark:border-zinc-800/80 dark:bg-[#111113] dark:hover:border-zinc-700 dark:hover:bg-zinc-900/70"
                >
                  <div className="flex items-center justify-between gap-3 text-[13px] font-semibold text-zinc-900 dark:text-zinc-100">
                    <span>{item.label}</span>
                    <ArrowRight className="h-4 w-4 shrink-0 text-zinc-400 transition group-hover:translate-x-0.5 group-hover:text-zinc-700 dark:group-hover:text-zinc-200" />
                  </div>
                  <p className="mt-1.5 line-clamp-1 text-xs leading-relaxed text-zinc-500 sm:mt-2 sm:line-clamp-2 dark:text-zinc-400">
                    {item.prompt}
                  </p>
                </button>
              ))}
            </div>

            <div className="mt-6 flex flex-wrap items-center justify-center gap-4 pb-4 sm:mt-7">
              <button
                type="button"
                onClick={() => sendMessage('Run a live end-to-end EVM escrow and NFT simulation')}
                className="inline-flex items-center gap-2 rounded-xl border border-zinc-200 bg-white px-4 py-2 text-xs font-medium text-zinc-700 transition hover:bg-zinc-50 dark:border-zinc-800 dark:bg-[#111113] dark:text-zinc-300 dark:hover:bg-zinc-900"
              >
                <Play className="h-3.5 w-3.5 text-emerald-500" />
                <span>Run Live E2E Pipeline</span>
              </button>
              <Link
                href="/buyer"
                className="inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-medium text-zinc-500 transition hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100"
              >
                <span>Open Buyer Deal Room</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </div>
          </div>
        ) : (
          <div className="space-y-8 pt-1">
            <div className="flex items-center justify-between border-b border-zinc-200/70 pb-4 dark:border-zinc-800/70">
              <span className="font-mono text-[11px] text-zinc-400">
                AI Broker Thread ({messages.length} turns)
              </span>
              <button
                type="button"
                onClick={() => {
                  setMessages([]);
                  setSimEvents([]);
                  setSimResult(null);
                  setError(null);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs text-zinc-500 transition hover:bg-zinc-100 hover:text-zinc-900 dark:hover:bg-zinc-900 dark:hover:text-zinc-100"
              >
                <RotateCcw className="h-3 w-3" />
                <span>New Chat</span>
              </button>
            </div>

            {messages.map((msg) => (
              <div
                key={msg.id}
                className={cn(
                  'flex flex-col gap-3',
                  msg.role === 'user' ? 'items-end' : 'items-start'
                )}
              >
                {msg.role === 'user' ? (
                  <div className="max-w-[85%] rounded-2xl bg-zinc-900 px-5 py-3 text-sm leading-relaxed text-white dark:bg-zinc-100 dark:text-zinc-950">
                    {msg.content}
                  </div>
                ) : (
                  <div className="w-full space-y-5">
                    <div className="flex items-center gap-2.5 text-xs text-zinc-500 dark:text-zinc-400">
                      <span className="flex h-7 w-7 items-center justify-center rounded-full border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
                        <Sparkles className="h-3.5 w-3.5 text-zinc-700 dark:text-zinc-300" />
                      </span>
                      <span className="font-semibold text-zinc-900 dark:text-zinc-100">
                        AI Broker
                      </span>
                      {msg.providerUsed && (
                        <span className="font-mono text-[11px] text-zinc-400">
                          · {msg.providerUsed}
                        </span>
                      )}
                    </div>

                    <div className="text-sm leading-relaxed text-zinc-700 sm:pl-9 dark:text-zinc-200">
                      {msg.content}
                    </div>

                    {/* Inline Action Cards with 8pt Spacing Rhythm */}
                    <div className="space-y-5 sm:pl-9">
                      {/* 1. Blind Idea Teasers */}
                      {msg.payload?.teasers && msg.payload.teasers.length > 0 && (
                        <div className="space-y-5">
                          {msg.payload.teasers.map((teaser: BlindIdeaTeaser) => {
                            const unlocked = unlockedByIdeaId[teaser.ideaId];
                            return (
                              <div
                                key={teaser.ideaId}
                                className="space-y-5 rounded-2xl border border-zinc-200/90 bg-white p-5 sm:p-6 dark:border-zinc-800/80 dark:bg-[#111113]"
                              >
                                <div className="flex flex-wrap items-center justify-between gap-3">
                                  <div className="flex items-center gap-2">
                                    <Badge tone="slate">{teaser.domain.toUpperCase()}</Badge>
                                    {!unlocked ? (
                                      <Badge tone="amber">
                                        <Lock className="h-3 w-3" />
                                        REDACTED
                                      </Badge>
                                    ) : (
                                      <Badge tone="emerald">
                                        <Unlock className="h-3 w-3" />
                                        UNLOCKED
                                      </Badge>
                                    )}
                                  </div>
                                  <span className="font-mono text-xs font-semibold text-emerald-600 dark:text-emerald-400">
                                    {teaser.fitScore.toFixed(0)}% fit
                                  </span>
                                </div>

                                <p className="text-[13px] leading-relaxed text-zinc-600 dark:text-zinc-300">
                                  {unlocked ? unlocked.idea.fullDescription : teaser.redactedTeaser}
                                </p>

                                <div className="grid gap-4 sm:grid-cols-3">
                                  <ScoreBar label="Novelty" score={teaser.noveltyScore} />
                                  <ScoreBar label="Feasibility" score={teaser.feasibilityScore} />
                                  <ScoreBar label="Uniqueness" score={teaser.semanticUniquenessScore} />
                                </div>

                                <div className="flex flex-wrap items-center justify-between gap-4 border-t border-zinc-200/80 pt-4 dark:border-zinc-800/80">
                                  <span className="font-mono text-xs text-zinc-500">
                                    Raw IP ${teaser.estimatedRawPriceUsd.toLocaleString()} · Build ~$
                                    {teaser.estimatedBuildBudgetUsd.toLocaleString()}
                                  </span>

                                  {!unlocked ? (
                                    <button
                                      type="button"
                                      disabled={busyActionId === `unlock:${teaser.ideaId}`}
                                      onClick={() =>
                                        handleUnlockInChat(
                                          teaser,
                                          msg.payload?.desiredAsset ?? 'polished_product',
                                          msg.payload?.budgetUsd ?? 2800
                                        )
                                      }
                                      className="inline-flex items-center gap-2 rounded-xl bg-zinc-900 px-4 py-2 text-xs font-medium text-white transition hover:bg-zinc-800 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-950 dark:hover:bg-white"
                                    >
                                      <Unlock className="h-3.5 w-3.5" />
                                      <span>
                                        {busyActionId === `unlock:${teaser.ideaId}`
                                          ? 'Unlocking...'
                                          : `Unlock (${teaser.unlockCostCredits} Cr)`}
                                      </span>
                                    </button>
                                  ) : (
                                    <div className="flex flex-wrap items-center gap-3">
                                      {unlocked.projectId && !unlocked.commissioned && !unlocked.settled && (
                                        <button
                                          type="button"
                                          disabled={busyActionId === `commission:${unlocked.projectId}`}
                                          onClick={() =>
                                            handleCommissionInChat(teaser.ideaId, unlocked.projectId!)
                                          }
                                          className="inline-flex items-center gap-2 rounded-xl bg-zinc-900 px-4 py-2 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-950"
                                        >
                                          <Play className="h-3.5 w-3.5" />
                                          <span>
                                            {busyActionId === `commission:${unlocked.projectId}`
                                              ? 'Decomposing...'
                                              : 'Commission Build'}
                                          </span>
                                        </button>
                                      )}
                                      {unlocked.projectId && unlocked.commissioned && !unlocked.settled && (
                                        <button
                                          type="button"
                                          disabled={busyActionId === `settle:${unlocked.projectId}`}
                                          onClick={() =>
                                            handleSettleInChat(teaser.ideaId, unlocked.projectId!)
                                          }
                                          className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
                                        >
                                          <Coins className="h-3.5 w-3.5" />
                                          <span>
                                            {busyActionId === `settle:${unlocked.projectId}`
                                              ? 'Settling...'
                                              : 'Settle EVM & Mint NFT'}
                                          </span>
                                        </button>
                                      )}
                                      {unlocked.settled && (
                                        <Badge tone="emerald">
                                          Settled · Token #{unlocked.settled.onChainTokenId ?? 'offchain'}
                                        </Badge>
                                      )}
                                      <Link
                                        href="/buyer"
                                        className="text-xs font-medium text-zinc-600 underline hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100"
                                      >
                                        Deal Room →
                                      </Link>
                                    </div>
                                  )}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}

                      {/* 2. 3-Way Comparison Benchmark Table */}
                      {msg.payload?.benchmark && (
                        <BenchmarkInlineCard benchmark={msg.payload.benchmark} />
                      )}

                      {/* 3. Idea Audit Gate Card */}
                      {msg.payload?.audit && (
                        <IdeaAuditInlineCard
                          audit={msg.payload.audit}
                          draft={msg.payload.draftIdea}
                          savedIdea={savedIdeaMap[msg.id]}
                          busy={busyActionId === `save:${msg.id}`}
                          onSave={() =>
                            msg.payload?.draftIdea &&
                            handleSaveAuditedIdea(msg.id, msg.payload.draftIdea)
                          }
                        />
                      )}

                      {/* 4. Worker Clean-Room Queue / L1 Status */}
                      {msg.payload?.tasks && (
                        <WorkerInlineCards
                          tasks={msg.payload.tasks}
                          ossTickets={msg.payload.ossTickets ?? []}
                          actorLevel={msg.payload.actorLevel ?? 'L1'}
                          unlockedPaidTasks={Boolean(msg.payload.unlockedPaidTasks)}
                          claimedTaskIds={claimedTaskIds}
                          busyActionId={busyActionId}
                          onClaim={handleClaimTaskInChat}
                        />
                      )}

                      {/* 5. Live SSE E2E Simulation Card */}
                      {msg.intent === 'run_e2e_sim' && (
                        <div className="space-y-4 rounded-2xl border border-zinc-200/90 bg-white p-5 sm:p-6 dark:border-zinc-800/80 dark:bg-[#111113]">
                          <div className="flex flex-wrap items-center justify-between gap-3">
                            <span className="text-[13px] font-semibold text-zinc-900 dark:text-zinc-100">
                              Live Multi-Agent E2E Execution
                            </span>
                            {simRunning ? (
                              <LoadingInline label="Streaming SSE..." />
                            ) : simResult?.summary?.passed ? (
                              <Badge tone="emerald">
                                PASSED · ERC-721 #{simResult.summary.onChainTokenId}
                              </Badge>
                            ) : (
                              <button
                                type="button"
                                onClick={() => runInlineSimulation(msg.payload?.simConfig)}
                                className="rounded-xl bg-zinc-900 px-3 py-1.5 text-xs font-medium text-white dark:bg-zinc-100 dark:text-zinc-950"
                              >
                                Re-run Pipeline
                              </button>
                            )}
                          </div>

                          <div className="space-y-2.5">
                            {simEvents.map((ev, idx) => (
                              <div
                                key={`${ev.step}-${ev.stage}-${idx}`}
                                className="flex items-center gap-3 text-xs text-zinc-600 dark:text-zinc-300"
                              >
                                <CheckCircle2
                                  className={cn(
                                    'h-4 w-4 shrink-0',
                                    ev.status === 'completed'
                                      ? 'text-emerald-500'
                                      : ev.status === 'failed'
                                        ? 'text-rose-500'
                                        : 'text-zinc-400'
                                  )}
                                />
                                <span className="font-mono text-[11px] text-zinc-400">
                                  {ev.stage}
                                </span>
                                <span className="truncate">{ev.message}</span>
                              </div>
                            ))}
                          </div>

                          {simResult?.summary && (
                            <div className="flex flex-wrap gap-2 border-t border-zinc-200/80 pt-4 dark:border-zinc-800/80">
                              {simResult.summary.lockTxHash && (
                                <HashPill label="Lock" value={simResult.summary.lockTxHash} />
                              )}
                              {simResult.summary.releaseTxHash && (
                                <HashPill label="Release" value={simResult.summary.releaseTxHash} />
                              )}
                              {simResult.summary.mintTxHash && (
                                <HashPill label="NFT Mint" value={simResult.summary.mintTxHash} />
                              )}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            ))}

            {sending && (
              <div className="sm:pl-9">
                <LoadingInline label="AI Broker is analyzing & querying live vault..." />
              </div>
            )}
            <div ref={endRef} />
          </div>
        )}
      </div>

      {/* Bottom Chat Composer — solid opaque dock prevents scrolled content peeking underneath */}
      <div className="sticky bottom-[57px] z-20 -mx-2 bg-[var(--bg-canvas)] px-2 pb-4 pt-3 md:bottom-0 md:pb-6 md:pt-4">
        {error && (
          <div className="mb-3">
            <ErrorBanner error={error} />
          </div>
        )}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            sendMessage();
          }}
          className="rounded-2xl border border-zinc-200/90 bg-white p-3.5 shadow-sm transition focus-within:border-zinc-400 dark:border-zinc-800 dark:bg-[#111113] dark:focus-within:border-zinc-600"
        >
          <textarea
            rows={2}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                sendMessage();
              }
            }}
            placeholder="Ask AI Broker to match an idea, audit your pitch, compare vs Upwork/Cursor, or find tasks..."
            className="w-full resize-none bg-transparent px-2 py-1 text-sm leading-relaxed text-zinc-900 placeholder:text-zinc-400 focus:outline-none dark:text-zinc-100"
          />
          <div className="mt-2 flex items-center justify-between gap-3 px-1">
            <span className="truncate font-mono text-[11px] text-zinc-400">
              {activeActor
                ? `Acting as ${activeActor.displayName} (${activeActor.level})`
                : 'BrokerForge AI'}
            </span>
            <button
              type="submit"
              disabled={sending || !input.trim()}
              aria-label="Send message"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-zinc-900 text-white transition hover:bg-zinc-800 disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-950 dark:hover:bg-white"
            >
              <ArrowUp className="h-4 w-4" />
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function BenchmarkInlineCard({ benchmark }: { benchmark: ComparisonBenchmark }) {
  const rows = [benchmark.brokerforge, benchmark.upwork, benchmark.cursorSolo];
  return (
    <div className="overflow-x-auto rounded-2xl border border-zinc-200/90 bg-white dark:border-zinc-800/80 dark:bg-[#111113]">
      <table className="w-full text-left text-xs">
        <thead>
          <tr className="border-b border-zinc-200/80 font-mono text-[11px] uppercase text-zinc-500 dark:border-zinc-800/80">
            <th className="px-5 py-3.5">Platform</th>
            <th className="px-4 py-3.5">Cost</th>
            <th className="px-4 py-3.5">Timeline</th>
            <th className="px-4 py-3.5">Buyer Hrs</th>
            <th className="px-4 py-3.5">QA</th>
            <th className="px-5 py-3.5">GTM + IP</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-zinc-200/80 dark:divide-zinc-800/80">
          {rows.map((r) => {
            const isBf = r.platform === 'brokerforge';
            return (
              <tr key={r.platform} className={isBf ? 'bg-zinc-50/70 dark:bg-zinc-900/50' : ''}>
                <td className="px-5 py-4 font-medium text-zinc-900 dark:text-zinc-100">
                  <div className="flex flex-wrap items-center gap-2">
                    <span>{r.label}</span>
                    {isBf && (
                      <span className="rounded-md bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] font-semibold text-emerald-600 dark:text-emerald-400">
                        BEST FIT
                      </span>
                    )}
                  </div>
                </td>
                <td className="px-4 py-4 font-mono tabular-nums">
                  ${r.estimatedTotalUsd.toLocaleString()}
                </td>
                <td className="px-4 py-4 font-mono tabular-nums">{r.estimatedTimelineDays}d</td>
                <td className="px-4 py-4 font-mono tabular-nums">{r.buyerManagementHours}h</td>
                <td className="px-4 py-4 font-mono tabular-nums">{r.independentQaScore}/100</td>
                <td className="px-5 py-4 font-mono">
                  {r.includesAnalyticsAndGtm && r.includesIpProvenance ? 'Included' : 'Partial'}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function IdeaAuditInlineCard({
  audit,
  draft,
  savedIdea,
  busy,
  onSave,
}: {
  audit: IdeaAuditResult;
  draft?: BrokerChatResponse['payload']['draftIdea'];
  savedIdea?: VaultIdea;
  busy: boolean;
  onSave: () => void;
}) {
  return (
    <div className="space-y-5 rounded-2xl border border-zinc-200/90 bg-white p-5 sm:p-6 dark:border-zinc-800/80 dark:bg-[#111113]">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Badge tone={audit.antiSpamPassed && audit.qualifiesForInstantBounty ? 'emerald' : 'rose'}>
          {audit.antiSpamPassed && audit.qualifiesForInstantBounty
            ? `QUALIFIES · +${audit.conditionalBountyCredits} Cr`
            : 'AUDIT FLAGGED'}
        </Badge>
        <span className="font-mono text-xs text-zinc-500">
          Est. IP ${audit.rawIdeaValuationUsd.toLocaleString()} · Build ~$
          {audit.suggestedBuildBudgetUsd.toLocaleString()}
        </span>
      </div>
      <div className="grid gap-4 sm:grid-cols-3">
        <ScoreBar label="Novelty" score={audit.noveltyScore} />
        <ScoreBar label="Feasibility" score={audit.feasibilityScore} />
        <ScoreBar label="Uniqueness" score={audit.semanticUniquenessScore} />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-4 border-t border-zinc-200/80 pt-4 dark:border-zinc-800/80">
        {savedIdea ? (
          <div className="flex flex-wrap items-center gap-2.5 text-xs text-emerald-600 dark:text-emerald-400">
            <ShieldCheck className="h-4 w-4" />
            <span>Vaulted ({savedIdea.bountyStatus})</span>
            <HashPill value={savedIdea.priorityHash} />
          </div>
        ) : draft ? (
          <button
            type="button"
            disabled={busy}
            onClick={onSave}
            className="rounded-xl bg-zinc-900 px-4 py-2 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-950"
          >
            {busy ? 'Locking in Vault...' : 'Save to Vault & Claim Bounty'}
          </button>
        ) : null}
        <Link href="/ideator" className="text-xs font-medium text-zinc-500 underline hover:text-zinc-900 dark:hover:text-zinc-100">
          Open Vault →
        </Link>
      </div>
    </div>
  );
}

function WorkerInlineCards({
  tasks,
  ossTickets,
  actorLevel,
  unlockedPaidTasks,
  claimedTaskIds,
  busyActionId,
  onClaim,
}: {
  tasks: CleanRoomTaskPacket[];
  ossTickets: OssTicket[];
  actorLevel: string;
  unlockedPaidTasks: boolean;
  claimedTaskIds: Record<string, boolean>;
  busyActionId: string | null;
  onClaim: (taskId: string) => void;
}) {
  return (
    <div className="space-y-4">
      {!unlockedPaidTasks && ossTickets.length > 0 && (
        <div className="space-y-3 rounded-2xl border border-amber-300/60 bg-amber-50/50 p-5 text-xs dark:border-amber-500/30 dark:bg-amber-950/20">
          <div className="font-semibold text-amber-900 dark:text-amber-200">
            Level {actorLevel} Proving Ground — {ossTickets.length} Open OSS Tickets
          </div>
          <div className="space-y-2">
            {ossTickets.map((t) => (
              <div key={t.id} className="flex items-center justify-between gap-4 text-zinc-700 dark:text-zinc-300">
                <span className="truncate">{t.title}</span>
                <span className="shrink-0 font-mono text-[11px]">+{t.xpReward} XP</span>
              </div>
            ))}
          </div>
          <Link
            href="/jury"
            className="inline-flex items-center gap-1.5 pt-1 font-medium text-amber-800 underline dark:text-amber-300"
          >
            <span>Open L1 Jury &amp; OSS Arena</span>
            <ArrowRight className="h-3.5 w-3.5" />
          </Link>
        </div>
      )}

      {tasks.map((t) => (
        <div
          key={t.id}
          className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-zinc-200/90 bg-white p-5 dark:border-zinc-800/80 dark:bg-[#111113]"
        >
          <div className="min-w-0 flex-1 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone="slate">{t.taskKind.toUpperCase()}</Badge>
              <Badge tone="emerald">{t.requiredLevel}</Badge>
              <span className="font-mono text-xs font-semibold text-emerald-600 dark:text-emerald-400">
                ${t.bountyUsdc} USDC
              </span>
            </div>
            <div className="text-[13px] font-medium text-zinc-900 dark:text-zinc-100">
              {t.title}
            </div>
          </div>

          {claimedTaskIds[t.id] ? (
            <Badge tone="emerald">
              <Check className="h-3 w-3" />
              Claimed
            </Badge>
          ) : unlockedPaidTasks ? (
            <button
              type="button"
              disabled={busyActionId === `claim:${t.id}`}
              onClick={() => onClaim(t.id)}
              className="inline-flex items-center gap-2 rounded-xl bg-zinc-900 px-4 py-2 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-950"
            >
              <Cpu className="h-3.5 w-3.5" />
              <span>{busyActionId === `claim:${t.id}` ? 'Claiming...' : 'Claim'}</span>
            </button>
          ) : (
            <Badge tone="amber">Requires L2+</Badge>
          )}
        </div>
      ))}
    </div>
  );
}

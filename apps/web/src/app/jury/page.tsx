'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  LEVEL_MIN_XP,
  type CleanRoomTaskPacket,
  type JuryConsensus,
  type JuryVote,
  type OssRepository,
  type OssTicket,
  type TaskSubmission,
} from '@brokerforge/shared';
import {
  ArrowRight,
  Award,
  CheckCircle2,
  GitPullRequest,
  Scale,
  Sparkles,
  ThumbsDown,
  ThumbsUp,
} from 'lucide-react';
import { useApp } from '@/components/AppContext';
import { api, CastJuryVoteResponse, JuryQueueItem, JuryQueueResponse } from '@/lib/api';
import {
  Badge,
  Card,
  CardHeader,
  DisclosurePanel,
  EmptyState,
  ErrorBanner,
  FIELD_CLASS,
  HashPill,
  JsonBlock,
  LoadingInline,
  MetricCell,
  MetricStrip,
  PageHeader,
  cn,
} from '@/components/ui/Primitives';

function normalizeJuryItems(res: JuryQueueResponse): JuryQueueItem[] {
  if (Array.isArray(res.items)) return res.items;
  const subs = res.submissions ?? [];
  return subs.map((submission) => ({
    submission,
    task: res.tasksById?.[submission.taskId] as CleanRoomTaskPacket,
    votes: res.votesBySubmission?.[submission.id] ?? [],
    consensus: res.consensusBySubmission?.[submission.id] ?? null,
  }));
}

export default function JuryAndOssPage() {
  const { actors, activeActor, setActiveActorId, getAuthForActor, refreshActors } = useApp();
  const juryActors = actors
    .filter((a) => a.roles.includes('jury'))
    .sort((a, b) => a.levelNumber - b.levelNumber);
  const effectiveJuror =
    activeActor && activeActor.roles.includes('jury')
      ? activeActor
      : juryActors[0] ?? null;

  const jurorAuth = getAuthForActor(effectiveJuror?.id);

  const [tab, setTab] = useState<'jury' | 'oss'>('jury');
  const [queueItems, setQueueItems] = useState<JuryQueueItem[]>([]);
  const [repositories, setRepositories] = useState<OssRepository[]>([]);
  const [tickets, setTickets] = useState<OssTicket[]>([]);

  // Vote state
  const [activeSubmissionId, setActiveSubmissionId] = useState<string>('');
  const [score, setScore] = useState<number>(84);
  const [passed, setPassed] = useState<boolean>(true);
  const [strengthsText, setStrengthsText] = useState<string>(
    'Clean modular contract adherence, Deterministic edge-case coverage'
  );
  const [defectsText, setDefectsText] = useState<string>('');
  const [changesText, setChangesText] = useState<string>('');
  const [confidence, setConfidence] = useState<number>(0.9);
  const [voting, setVoting] = useState<boolean>(false);
  const [lastConsensusResult, setLastConsensusResult] = useState<CastJuryVoteResponse | null>(null);

  // OSS state
  const [prUrls, setPrUrls] = useState<Record<string, string>>({});
  const [ossBusyId, setOssBusyId] = useState<string | null>(null);

  const [loading, setLoading] = useState<boolean>(true);
  const [banner, setBanner] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadJuryAndOss = useCallback(async () => {
    if (!effectiveJuror?.id) return;
    setLoading(true);
    try {
      const scopedAuth = getAuthForActor(effectiveJuror.id);
      const [juryRes, ossRes] = await Promise.all([
        api.getJuryQueue(scopedAuth),
        api.getOssTickets(scopedAuth),
      ]);
      const items = normalizeJuryItems(juryRes);
      setQueueItems(items);
      setActiveSubmissionId((prev) => {
        if (prev && items.some((i) => i.submission.id === prev)) return prev;
        return items[0]?.submission.id ?? '';
      });
      setRepositories(ossRes.repositories ?? []);
      setTickets(ossRes.tickets ?? []);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load Jury & OSS data');
    } finally {
      setLoading(false);
    }
  }, [effectiveJuror?.id, getAuthForActor]);

  useEffect(() => {
    setBanner(null);
    setError(null);
    setLastConsensusResult(null);
  }, [effectiveJuror?.id]);

  useEffect(() => {
    loadJuryAndOss();
  }, [loadJuryAndOss]);

  const handleVoteSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!effectiveJuror?.id || !activeSubmissionId) return;
    setVoting(true);
    setError(null);
    setBanner(null);
    const currentItem = queueItems.find((q) => q.submission.id === activeSubmissionId);
    const wasRepeatVote = Boolean(
      currentItem?.votes.some((v) => v.jurorActorId === effectiveJuror.id)
    );
    try {
      const res = await api.castJuryVote(
        {
          submissionId: activeSubmissionId,
          jurorActorId: effectiveJuror.id,
          score,
          passed,
          structuredComments: {
            strengths: strengthsText
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean),
            defects: defectsText
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean),
            requestedChanges: changesText
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean),
            confidence,
          },
        },
        jurorAuth
      );
      const xpNote = wasRepeatVote ? 'Vote updated' : 'Jury vote cast (+15 XP)';
      const consensusNote = res.quorumReached && res.consensus
        ? `Quorum reached! Consensus synthesized (${res.consensus.weightedScore.toFixed(1)}/100 · ${
            res.consensus.passed ? 'APPROVED' : 'REVISION TICKET ISSUED'
          }).`
        : `Vote recorded — awaiting quorum (${(currentItem?.votes.length ?? 0) + (wasRepeatVote ? 0 : 1)}/${res.quorumRequired ?? 3} votes).`;
      if (res.quorumReached) {
        setLastConsensusResult(res);
      }
      await Promise.all([loadJuryAndOss(), refreshActors()]);
      setBanner(`${xpNote}. ${consensusNote}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to submit jury vote');
    } finally {
      setVoting(false);
    }
  };

  const handleClaimTicket = async (ticketId: string) => {
    if (!effectiveJuror?.id) return;
    setOssBusyId(ticketId);
    setError(null);
    setBanner(null);
    try {
      await api.claimOssTicket(ticketId, jurorAuth);
      setBanner('Claimed AI-managed OSS starter ticket. Submit your PR link to earn XP!');
      await loadJuryAndOss();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to claim OSS ticket');
    } finally {
      setOssBusyId(null);
    }
  };

  const handleSubmitTicket = async (ticketId: string) => {
    if (!effectiveJuror?.id) return;
    setOssBusyId(ticketId);
    setError(null);
    setBanner(null);
    const prUrl =
      prUrls[ticketId]?.trim() ||
      `https://github.com/brokerforge/oss-proving-ground/pull/${Math.floor(100 + Math.random() * 900)}`;
    try {
      const res = await api.submitOssTicket(
        ticketId,
        {
          actorId: effectiveJuror.id,
          submissionPrUrl: prUrl,
          notes: 'All unit checks and clean-room lint gates verified.',
        },
        jurorAuth
      );
      await Promise.all([loadJuryAndOss(), refreshActors()]);
      setBanner(
        `AI Maintainer merged PR! +${res.xpAwarded ?? res.ticket.xpReward} XP awarded${
          res.leveledUp ? ' — PROMOTED TO L2 (Paid Uber Tasks Unlocked!)' : '.'
        }`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to submit OSS PR');
    } finally {
      setOssBusyId(null);
    }
  };

  const xp = effectiveJuror?.xp ?? 0;
  const levelNum = effectiveJuror?.levelNumber ?? 1;
  const l2Threshold = LEVEL_MIN_XP.L2;
  const l2Progress = Math.min(100, Math.round((xp / l2Threshold) * 100));
  const selectedItem =
    queueItems.find((q) => q.submission.id === activeSubmissionId) ?? queueItems[0] ?? null;

  return (
    <div className="space-y-10">
      <PageHeader
        title="Level-1 Jury & OSS Proving Ground"
        subtitle="Score sandbox deliverables for AI consensus or merge starter OSS tickets to unlock L2–L5 bounties."
        action={
          <div className="flex flex-col gap-1.5">
            <label className="text-[11px] font-medium uppercase tracking-wider text-zinc-500">
              Juror / Contributor
            </label>
            <select
              aria-label="Juror Actor"
              value={effectiveJuror?.id ?? ''}
              onChange={(e) => setActiveActorId(e.target.value)}
              className="min-w-[260px] max-w-full rounded-xl border border-zinc-200 bg-white px-3.5 py-2 text-xs font-medium text-zinc-900 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100"
            >
              {juryActors.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.displayName} ({a.level} · {a.xp} XP)
                </option>
              ))}
            </select>
          </div>
        }
      />

      <ErrorBanner error={error} onRetry={loadJuryAndOss} />

      {banner && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-emerald-400/50 bg-emerald-50/70 px-5 py-4 text-xs text-emerald-900 dark:border-emerald-500/30 dark:bg-emerald-950/30 dark:text-emerald-200">
          <div className="flex items-center gap-3">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" />
            <span className="leading-relaxed">{banner}</span>
          </div>
          {levelNum >= 2 && (
            <Link
              href="/worker"
              className="inline-flex items-center gap-1.5 font-semibold text-emerald-700 underline dark:text-emerald-300"
            >
              <span>Claim L2+ Paid Tasks</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          )}
        </div>
      )}

      {/* Unified Swiss Bento Metric Strip */}
      <MetricStrip cols={4}>
        <MetricCell
          label="L1 → L2 Progress"
          value={`${xp} XP`}
          badge={
            <Badge tone={levelNum >= 2 ? 'emerald' : 'amber'}>
              {effectiveJuror?.level ?? 'L1'}
            </Badge>
          }
          progressPct={l2Progress}
          progressTone="amber"
          sub={levelNum >= 2 ? 'L2 UNLOCKED' : `${Math.max(0, l2Threshold - xp)} XP to L2`}
        />
        <MetricCell
          label="Jury Queue"
          value={queueItems.length}
          sub="Sandbox artifacts awaiting consensus"
        />
        <MetricCell
          label="OSS Tickets"
          value={tickets.length}
          sub={`${tickets.filter((t) => t.status === 'open').length} open starter tickets`}
        />
        <MetricCell
          label="Juror Reputation"
          value={`${(effectiveJuror?.reputationScore ?? 0).toFixed(1)}/100`}
          sub="Weighted by consensus alignment"
          tone="emerald"
        />
      </MetricStrip>

      {/* Calm Segmented Tab Switch */}
      <div className="flex flex-wrap items-center gap-3 border-b border-zinc-200/80 pb-5 dark:border-zinc-800/80">
        <button
          type="button"
          onClick={() => setTab('jury')}
          className={cn(
            'inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-xs font-semibold transition',
            tab === 'jury'
              ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950'
              : 'border border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-300'
          )}
        >
          <Scale className="h-3.5 w-3.5" />
          <span>(a) Jury Verification Queue ({queueItems.length})</span>
        </button>
        <button
          type="button"
          onClick={() => setTab('oss')}
          className={cn(
            'inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-xs font-semibold transition',
            tab === 'oss'
              ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950'
              : 'border border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-300'
          )}
        >
          <GitPullRequest className="h-3.5 w-3.5" />
          <span>(b) AI-Managed OSS Proving Ground ({tickets.length})</span>
        </button>
        {loading && <LoadingInline />}
      </div>

      {/* Quorum Verdict Card */}
      {lastConsensusResult?.quorumReached && lastConsensusResult.consensus && (
        <div className="space-y-3 rounded-2xl border border-zinc-200 bg-zinc-50/70 p-6 text-xs dark:border-zinc-800 dark:bg-zinc-900/50">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 font-semibold text-zinc-900 dark:text-zinc-100">
              <Sparkles className="h-4 w-4 text-zinc-500 dark:text-zinc-400" />
              <span>
                Quorum Verdict Synthesized —{' '}
                {lastConsensusResult.task?.title ?? lastConsensusResult.consensus.submissionId.slice(0, 8)}
              </span>
            </div>
            <Badge tone={lastConsensusResult.consensus.passed ? 'emerald' : 'rose'}>
              {lastConsensusResult.consensus.passed ? 'APPROVED' : 'REVISION REQUESTED'} ·{' '}
              {lastConsensusResult.consensus.weightedScore.toFixed(1)}/100
            </Badge>
          </div>
          {lastConsensusResult.consensus.synthesizedRevisionTicket && (
            <p className="leading-relaxed text-zinc-700 dark:text-zinc-300">
              <span className="font-semibold">AI Broker Revision Ticket: </span>
              {lastConsensusResult.consensus.synthesizedRevisionTicket}
            </p>
          )}
          {lastConsensusResult.autoRevisedSubmission && (
            <p className="font-mono text-[11px] text-emerald-700 dark:text-emerald-300">
              Internal AI Employee auto-submitted revised artifact ({lastConsensusResult.autoRevisedSubmission.id.slice(0, 8)}…) back to Jury queue.
            </p>
          )}
        </div>
      )}

      {/* TAB A: Jury Verification Queue */}
      {tab === 'jury' && (
        <div className="grid gap-8 lg:grid-cols-12">
          <Card className="lg:col-span-7">
            <CardHeader
              title="Sandbox Deliverables & Live Jury Consensus"
              subtitle="Select a deliverable to inspect full artifacts, votes, and cast a verification score."
            />
            <div className="space-y-5 p-6">
              {queueItems.length === 0 ? (
                <EmptyState
                  title="No submissions currently waiting in Jury Queue"
                  description="Submit a clean-room deliverable from Dispatch or run the E2E pipeline on Agent API."
                />
              ) : (
                queueItems.map((item) => {
                  const isSelected = selectedItem?.submission.id === item.submission.id;
                  const sub: TaskSubmission = item.submission;
                  const consensus: JuryConsensus | null = item.consensus;
                  return (
                    <div
                      key={sub.id}
                      onClick={() => setActiveSubmissionId(sub.id)}
                      className={cn(
                        'cursor-pointer space-y-4 rounded-2xl border p-6 transition',
                        isSelected
                          ? 'border-zinc-400 bg-zinc-50/70 dark:border-zinc-600 dark:bg-zinc-900/50'
                          : 'border-zinc-200/90 bg-white hover:border-zinc-300 dark:border-zinc-800 dark:bg-zinc-950/30'
                      )}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="flex flex-wrap items-center gap-2">
                          {item.task && <Badge tone="blue">{item.task.taskKind.toUpperCase()}</Badge>}
                          <Badge
                            tone={
                              sub.status === 'approved'
                                ? 'emerald'
                                : sub.status === 'revision_requested'
                                  ? 'rose'
                                  : 'amber'
                            }
                          >
                            {sub.status.toUpperCase()}
                          </Badge>
                          <Badge tone="slate">
                            {sub.isAiEmployee ? 'AI EMPLOYEE' : 'WORKER SUBMISSION'}
                          </Badge>
                          {item.votes.some((v) => v.jurorActorId === effectiveJuror?.id) && (
                            <Badge tone="indigo">YOU VOTED</Badge>
                          )}
                        </div>
                        <HashPill label="Artifact" value={sub.artifactHash} />
                      </div>

                      <div className="space-y-1.5">
                        <h3 className="text-[15px] font-semibold leading-snug text-zinc-900 dark:text-zinc-100">
                          {item.task?.title ?? `Submission ${sub.id.slice(0, 8)}`}
                        </h3>
                        <p className="text-[13px] leading-relaxed text-zinc-600 dark:text-zinc-300">
                          {sub.summary}
                        </p>
                      </div>

                      <DisclosurePanel label="Inspect Deliverable Artifact & Sandbox Test Output">
                        <div className="space-y-4">
                          <div className="space-y-1.5">
                            <div className="font-mono text-[10px] uppercase text-zinc-500">
                              Deliverable Artifact
                            </div>
                            <JsonBlock data={sub.deliverableArtifact} maxHeight="max-h-48" />
                          </div>
                          <div className="space-y-1.5">
                            <div className="font-mono text-[10px] uppercase text-zinc-500">
                              Sandbox Test Results
                            </div>
                            <JsonBlock data={sub.testResults} maxHeight="max-h-40" />
                          </div>
                        </div>
                      </DisclosurePanel>

                      {/* Hairline-Divided Juror Votes */}
                      <div className="space-y-3 border-t border-zinc-200/80 pt-4 dark:border-zinc-800/80">
                        <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
                          <span className="font-mono text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
                            Juror Votes ({item.votes.length})
                          </span>
                          {consensus && (
                            <div className="flex items-center gap-2">
                              <Badge tone={consensus.passed ? 'emerald' : 'amber'}>
                                Weighted {consensus.weightedScore.toFixed(1)}/100
                              </Badge>
                              {consensus.outlierJurorIds.length > 0 && (
                                <Badge tone="rose">
                                  {consensus.outlierJurorIds.length} Outlier Downweighted
                                </Badge>
                              )}
                            </div>
                          )}
                        </div>

                        {item.votes.length > 0 && (
                          <div className="divide-y divide-zinc-200/70 rounded-xl border border-zinc-200/80 bg-zinc-50/50 px-4 dark:divide-zinc-800/70 dark:border-zinc-800 dark:bg-zinc-950/40">
                            {item.votes.map((v: JuryVote) => (
                              <div key={v.id} className="space-y-1 py-3 text-xs">
                                <div className="flex items-center justify-between font-mono text-[11px]">
                                  <span className="font-medium text-zinc-800 dark:text-zinc-200">
                                    Score {v.score} · {v.passed ? 'PASS' : 'REVISE'}
                                  </span>
                                  <span className="text-zinc-500">
                                    Weight {v.outlierWeight.toFixed(2)}
                                  </span>
                                </div>
                                {v.structuredComments.requestedChanges.length > 0 && (
                                  <div className="leading-relaxed text-zinc-500 dark:text-zinc-400">
                                    Fix: {v.structuredComments.requestedChanges.join('; ')}
                                  </div>
                                )}
                              </div>
                            ))}
                          </div>
                        )}

                        {consensus?.synthesizedRevisionTicket && (
                          <div className="space-y-1.5 rounded-xl border border-zinc-200 bg-zinc-50/70 p-4 text-xs dark:border-zinc-800 dark:bg-zinc-900/50">
                            <div className="flex items-center gap-1.5 font-semibold text-zinc-900 dark:text-zinc-100">
                              <Sparkles className="h-3.5 w-3.5" />
                              <span>AI Broker Synthesized Revision Ticket</span>
                            </div>
                            <p className="leading-relaxed text-zinc-600 dark:text-zinc-300">
                              {consensus.synthesizedRevisionTicket}
                            </p>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </Card>

          {/* Cast Vote Form */}
          <Card className="lg:col-span-5">
            <CardHeader
              title="Cast Structured Jury Vote"
              subtitle="Earn +XP and trigger AI Broker consensus synthesis when quorum is reached."
            />
            <form onSubmit={handleVoteSubmit} className="space-y-5 p-6">
              {!selectedItem ? (
                <div className="text-xs text-zinc-500">
                  Select a submission on the left to review and score.
                </div>
              ) : (
                <>
                  <div className="rounded-xl border border-zinc-200/80 bg-zinc-50/70 p-4 text-xs leading-relaxed dark:border-zinc-800 dark:bg-zinc-900/50">
                    <span className="font-mono text-[11px] text-zinc-500">Reviewing · </span>
                    <span className="font-semibold text-zinc-900 dark:text-zinc-100">
                      {selectedItem.task?.title ?? selectedItem.submission.id}
                    </span>
                  </div>

                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between text-xs">
                      <label className="font-medium text-zinc-700 dark:text-zinc-300">
                        Quality &amp; Spec Compliance Score
                      </label>
                      <span className="font-mono font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
                        {score}/100
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      value={score}
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        setScore(val);
                        setPassed(val >= 70);
                      }}
                      className="w-full accent-zinc-800 dark:accent-zinc-200"
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <button
                      type="button"
                      onClick={() => setPassed(true)}
                      className={cn(
                        'flex items-center justify-center gap-2 rounded-xl border py-2.5 text-xs font-semibold transition',
                        passed
                          ? 'border-emerald-500 bg-emerald-600 text-white'
                          : 'border-zinc-200 text-zinc-600 dark:border-zinc-800 dark:text-zinc-300'
                      )}
                    >
                      <ThumbsUp className="h-3.5 w-3.5" />
                      <span>Pass Deliverable</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setPassed(false)}
                      className={cn(
                        'flex items-center justify-center gap-2 rounded-xl border py-2.5 text-xs font-semibold transition',
                        !passed
                          ? 'border-rose-500 bg-rose-600 text-white'
                          : 'border-zinc-200 text-zinc-600 dark:border-zinc-800 dark:text-zinc-300'
                      )}
                    >
                      <ThumbsDown className="h-3.5 w-3.5" />
                      <span>Request Revision</span>
                    </button>
                  </div>

                  <div className="space-y-2">
                    <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                      Strengths (comma-separated)
                    </label>
                    <input
                      type="text"
                      value={strengthsText}
                      onChange={(e) => setStrengthsText(e.target.value)}
                      className={FIELD_CLASS}
                    />
                  </div>

                  <div className="space-y-2">
                    <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                      Defects Found (comma-separated)
                    </label>
                    <input
                      type="text"
                      value={defectsText}
                      onChange={(e) => setDefectsText(e.target.value)}
                      placeholder="Missing null payload guard, flaky timeout assertion..."
                      className={FIELD_CLASS}
                    />
                  </div>

                  <div className="space-y-2">
                    <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                      Requested Clean-Room Changes (comma-separated)
                    </label>
                    <input
                      type="text"
                      value={changesText}
                      onChange={(e) => setChangesText(e.target.value)}
                      placeholder="Add strict Zod validation & negative test case..."
                      className={FIELD_CLASS}
                    />
                  </div>

                  <div className="space-y-2">
                    <div className="flex items-center justify-between text-xs">
                      <label className="font-medium text-zinc-700 dark:text-zinc-300">
                        Juror Confidence
                      </label>
                      <span className="font-mono tabular-nums">{(confidence * 100).toFixed(0)}%</span>
                    </div>
                    <input
                      type="range"
                      min={0.1}
                      max={1}
                      step={0.05}
                      value={confidence}
                      onChange={(e) => setConfidence(Number(e.target.value))}
                      className="w-full accent-zinc-800 dark:accent-zinc-200"
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={voting}
                    className="flex w-full items-center justify-center gap-2 rounded-xl bg-zinc-900 px-4 py-3 text-xs font-semibold text-white hover:bg-zinc-800 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-950 dark:hover:bg-white"
                  >
                    <Scale className="h-3.5 w-3.5" />
                    <span>
                      {voting
                        ? 'Synthesizing Vote...'
                        : selectedItem.votes.some((v) => v.jurorActorId === effectiveJuror?.id)
                          ? 'Update My Jury Vote'
                          : 'Cast Jury Vote & Synthesize'}
                    </span>
                  </button>
                </>
              )}
            </form>
          </Card>
        </div>
      )}

      {/* TAB B: AI-Managed OSS Proving Ground */}
      {tab === 'oss' && (
        <div className="space-y-8">
          <div className="grid gap-6 md:grid-cols-2">
            {repositories.map((repo) => (
              <Card key={repo.id} className="space-y-3 p-6">
                <div className="flex items-center justify-between gap-3">
                  <div className="text-[15px] font-semibold text-zinc-900 dark:text-zinc-100">
                    {repo.name}
                  </div>
                  <Badge tone="blue">{repo.language}</Badge>
                </div>
                <div className="font-mono text-[11px] text-zinc-500">{repo.repoUrl}</div>
                <p className="text-[13px] leading-relaxed text-zinc-600 dark:text-zinc-300">
                  {repo.description}
                </p>
                <div className="rounded-xl border border-zinc-200/80 bg-zinc-50/70 p-4 text-xs leading-relaxed text-zinc-700 dark:border-zinc-800 dark:bg-zinc-900/50 dark:text-zinc-300">
                  <span className="font-semibold text-zinc-900 dark:text-zinc-100">
                    AI Maintainer Notes:{' '}
                  </span>
                  {repo.aiMaintainerNotes}
                </div>
              </Card>
            ))}
          </div>

          <Card>
            <CardHeader
              title="Open-Source Starter Bounties (Level-1 XP Proving Ground)"
              subtitle="Claim an AI-maintained ticket, submit a PR URL, and earn XP to cross 100 XP (L2 unlock)."
            />
            <div className="divide-y divide-zinc-200/80 px-6 dark:divide-zinc-800/80">
              {tickets.length === 0 ? (
                <div className="py-6">
                  <EmptyState
                    title="No OSS tickets available"
                    description="Check DB seed status or refresh from API."
                  />
                </div>
              ) : (
                tickets.map((t) => {
                  const repo = repositories.find((r) => r.id === t.repoId);
                  const claimedByMe = t.claimedByActorId === effectiveJuror?.id;
                  return (
                    <div key={t.id} className="space-y-4 py-6">
                      <div className="flex flex-wrap items-start justify-between gap-4">
                        <div className="min-w-0 flex-1 space-y-2">
                          <div className="flex flex-wrap items-center gap-2">
                            {repo && <Badge tone="slate">{repo.slug}</Badge>}
                            <Badge tone="amber">{t.requiredLevel}</Badge>
                            <Badge
                              tone={
                                t.status === 'merged'
                                  ? 'emerald'
                                  : t.status === 'claimed'
                                    ? 'blue'
                                    : 'slate'
                              }
                            >
                              {t.status.toUpperCase()}
                            </Badge>
                          </div>
                          <h3 className="text-[15px] font-semibold text-zinc-900 dark:text-zinc-100">
                            {t.title}
                          </h3>
                          <p className="text-[13px] leading-relaxed text-zinc-600 dark:text-zinc-300">
                            {t.description}
                          </p>
                        </div>

                        <div className="shrink-0 space-y-1 text-right font-mono text-xs">
                          <div className="inline-flex items-center gap-1.5 font-semibold text-amber-600 dark:text-amber-400">
                            <Award className="h-3.5 w-3.5" />
                            <span>+{t.xpReward} XP</span>
                          </div>
                          <div className="text-[11px] text-emerald-600 dark:text-emerald-400">
                            +{t.bountyCredits} Credits
                          </div>
                        </div>
                      </div>

                      <ul className="space-y-1.5 text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
                        {t.acceptanceCriteria.map((c, idx) => (
                          <li key={idx}>• {c}</li>
                        ))}
                      </ul>

                      {t.aiReviewNotes && (
                        <div className="rounded-xl border border-emerald-300 bg-emerald-50/50 p-3.5 text-xs leading-relaxed text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-950/20 dark:text-emerald-200">
                          <span className="font-semibold">AI Maintainer Review: </span>
                          {t.aiReviewNotes}
                        </div>
                      )}

                      <div className="flex flex-wrap items-center gap-3 pt-1">
                        {t.status === 'open' && (
                          <button
                            type="button"
                            disabled={ossBusyId === t.id}
                            onClick={() => handleClaimTicket(t.id)}
                            className="rounded-xl bg-zinc-900 px-4 py-2 text-xs font-semibold text-white hover:bg-zinc-800 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-950 dark:hover:bg-white"
                          >
                            {ossBusyId === t.id ? 'Claiming...' : 'Claim Starter Ticket'}
                          </button>
                        )}

                        {t.status === 'claimed' && !claimedByMe && (
                          <Badge tone="amber">Claimed by another contributor</Badge>
                        )}

                        {t.status === 'claimed' && claimedByMe && (
                          <div className="flex w-full flex-wrap items-center gap-3 sm:w-auto">
                            <input
                              type="text"
                              value={prUrls[t.id] ?? ''}
                              onChange={(e) =>
                                setPrUrls((prev) => ({ ...prev, [t.id]: e.target.value }))
                              }
                              placeholder="https://github.com/brokerforge/sdk-ts/pull/42"
                              className={cn(FIELD_CLASS, 'min-w-0 flex-1 font-mono sm:min-w-[280px]')}
                            />
                            <button
                              type="button"
                              disabled={ossBusyId === t.id}
                              onClick={() => handleSubmitTicket(t.id)}
                              className="rounded-xl bg-emerald-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                            >
                              {ossBusyId === t.id ? 'AI Reviewing...' : 'Submit PR & Earn XP'}
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </Card>
        </div>
      )}
    </div>
  );
}

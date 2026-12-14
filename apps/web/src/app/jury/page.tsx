'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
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
  AlertTriangle,
  ArrowRight,
  Award,
  CheckCircle2,
  FileUp,
  GitPullRequest,
  RotateCcw,
  Scale,
  Sparkles,
  ThumbsDown,
  ThumbsUp,
  XCircle,
} from 'lucide-react';
import { useApp } from '@/components/AppContext';
import { ArtifactFilesViewer } from '@/components/ArtifactFilesViewer';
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
  const [queueStatusFilter, setQueueStatusFilter] = useState<
    'pending' | 'all' | 'approved' | 'revision_requested'
  >('pending');
  const [ossStatusFilter, setOssStatusFilter] = useState<
    'all' | 'open' | 'claimed' | 'merged' | 'rejected'
  >('all');
  const [queueItems, setQueueItems] = useState<JuryQueueItem[]>([]);
  const [repositories, setRepositories] = useState<OssRepository[]>([]);
  const [tickets, setTickets] = useState<OssTicket[]>([]);
  const patchUploadRef = useRef<HTMLInputElement | null>(null);
  const [patchUploadTargetId, setPatchUploadTargetId] = useState<string | null>(null);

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
  const [patchContents, setPatchContents] = useState<Record<string, string>>({});
  const [ossSummaries, setOssSummaries] = useState<Record<string, string>>({});
  const [ossFeedbackByTicketId, setOssFeedbackByTicketId] = useState<
    Record<
      string,
      {
        approved: boolean;
        notes: string;
        checkedCriteria?: string[];
        providerUsed?: string;
      }
    >
  >({});
  const [ossBusyId, setOssBusyId] = useState<string | null>(null);

  const [loading, setLoading] = useState<boolean>(true);
  const [banner, setBanner] = useState<{
    tone: 'emerald' | 'amber' | 'rose';
    message: string;
    checkedCriteria?: string[];
    providerUsed?: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadJuryAndOss = useCallback(async () => {
    if (!effectiveJuror?.id) return;
    setLoading(true);
    try {
      const scopedAuth = getAuthForActor(effectiveJuror.id);
      const [juryRes, ossRes] = await Promise.all([
        api.getJuryQueue(scopedAuth, queueStatusFilter),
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
  }, [effectiveJuror?.id, getAuthForActor, queueStatusFilter]);

  useEffect(() => {
    setBanner(null);
    setError(null);
    setLastConsensusResult(null);
    setOssFeedbackByTicketId({});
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
      setBanner({
        tone: res.quorumReached && res.consensus && !res.consensus.passed ? 'amber' : 'emerald',
        message: `${xpNote}. ${consensusNote}`,
      });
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
      setBanner({
        tone: 'emerald',
        message:
          'Claimed AI-managed OSS starter ticket. Enter a real GitHub PR URL or paste a patch/diff with a summary to earn XP.',
      });
      await loadJuryAndOss();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to claim OSS ticket');
    } finally {
      setOssBusyId(null);
    }
  };

  const handleReleaseTicket = async (ticketId: string) => {
    if (!effectiveJuror?.id) return;
    setOssBusyId(ticketId);
    setError(null);
    setBanner(null);
    try {
      await api.releaseOssTicket(ticketId, jurorAuth);
      setBanner({
        tone: 'amber',
        message: 'Released OSS ticket back into open proving ground pool.',
      });
      await loadJuryAndOss();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to release OSS ticket');
    } finally {
      setOssBusyId(null);
    }
  };

  const handleSubmitTicket = async (ticketId: string) => {
    if (!effectiveJuror?.id) return;
    const prUrl = (prUrls[ticketId] ?? '').trim();
    const patchContent = (patchContents[ticketId] ?? '').trim();
    const summary = (ossSummaries[ticketId] ?? '').trim();

    if (!prUrl && !patchContent) {
      setError('Provide a real GitHub PR URL or paste a code patch/diff before submitting.');
      return;
    }
    if (prUrl) {
      try {
        const parsed = new URL(prUrl);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          setError('GitHub PR URL must begin with https:// or http://');
          return;
        }
      } catch {
        setError('GitHub PR URL must be a valid URL (e.g. https://github.com/owner/repo/pull/42).');
        return;
      }
    }
    if (patchContent && patchContent.length < 15) {
      setError('Code patch/diff must be at least 15 characters when provided.');
      return;
    }
    if (summary.length < 10) {
      setError('Implementation summary must be at least 10 characters.');
      return;
    }

    setOssBusyId(ticketId);
    setError(null);
    setBanner(null);
    try {
      const res = await api.submitOssTicket(
        ticketId,
        {
          actorId: effectiveJuror.id,
          ...(prUrl ? { submissionPrUrl: prUrl } : {}),
          ...(patchContent ? { patchContent } : {}),
          summary,
        },
        jurorAuth
      );
      await Promise.all([loadJuryAndOss(), refreshActors()]);
      const reviewNotes =
        res.aiReviewNotes ||
        res.ticket.aiReviewNotes ||
        (res.approved
          ? 'AI Maintainer approved and merged submission.'
          : 'AI Maintainer rejected submission — revise patch or PR and resubmit.');
      setOssFeedbackByTicketId((prev) => ({
        ...prev,
        [ticketId]: {
          approved: res.approved,
          notes: reviewNotes,
          checkedCriteria: res.checkedCriteria,
          providerUsed: res.providerUsed,
        },
      }));
      if (res.approved) {
        setBanner({
          tone: 'emerald',
          message: `AI Maintainer merged submission! +${res.xpAwarded ?? res.ticket.xpReward} XP awarded${
            res.leveledUp ? ' — PROMOTED TO L2 (Paid Tasks Unlocked!)' : '.'
          }`,
          checkedCriteria: res.checkedCriteria,
          providerUsed: res.providerUsed,
        });
      } else {
        setBanner({
          tone: 'rose',
          message: `AI Maintainer rejected submission (not merged): ${reviewNotes}`,
          checkedCriteria: res.checkedCriteria,
          providerUsed: res.providerUsed,
        });
      }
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
        <div
          className={cn(
            'flex flex-wrap items-center justify-between gap-3 rounded-2xl border px-5 py-4 text-xs',
            banner.tone === 'rose'
              ? 'border-rose-400/50 bg-rose-50/70 text-rose-900 dark:border-rose-500/30 dark:bg-rose-950/30 dark:text-rose-200'
              : banner.tone === 'amber'
                ? 'border-amber-400/50 bg-amber-50/70 text-amber-900 dark:border-amber-500/30 dark:bg-amber-950/30 dark:text-amber-200'
                : 'border-emerald-400/50 bg-emerald-50/70 text-emerald-900 dark:border-emerald-500/30 dark:bg-emerald-950/30 dark:text-emerald-200'
          )}
        >
          <div className="flex min-w-0 flex-1 items-start gap-3">
            {banner.tone === 'rose' ? (
              <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-500" />
            ) : banner.tone === 'amber' ? (
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
            ) : (
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-500" />
            )}
            <div className="min-w-0 space-y-1">
              <div className="leading-relaxed">{banner.message}</div>
              {(banner.providerUsed || (banner.checkedCriteria && banner.checkedCriteria.length > 0)) && (
                <div className="font-mono text-[11px] opacity-80">
                  {banner.providerUsed ? `Reviewer: ${banner.providerUsed}` : ''}
                  {banner.providerUsed && banner.checkedCriteria?.length ? ' · ' : ''}
                  {banner.checkedCriteria?.length
                    ? `Checked criteria: ${banner.checkedCriteria.join(' | ')}`
                    : ''}
                </div>
              )}
            </div>
          </div>
          {banner.tone === 'emerald' && levelNum >= 2 && (
            <Link
              href="/worker"
              className="inline-flex shrink-0 items-center gap-1.5 font-semibold text-emerald-700 underline dark:text-emerald-300"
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
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-200/80 pb-5 dark:border-zinc-800/80">
        <div className="flex flex-wrap items-center gap-3">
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

        {tab === 'jury' ? (
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: 'pending', label: 'Needs Review' },
                { id: 'all', label: 'All History' },
                { id: 'approved', label: 'Approved' },
                { id: 'revision_requested', label: 'Revisions' },
              ] as const
            ).map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setQueueStatusFilter(f.id)}
                className={cn(
                  'rounded-lg px-2.5 py-1.5 text-[11px] font-medium transition',
                  queueStatusFilter === f.id
                    ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950'
                    : 'border border-zinc-200 text-zinc-600 dark:border-zinc-800 dark:text-zinc-400'
                )}
              >
                {f.label}
              </button>
            ))}
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-1.5">
            {(['all', 'open', 'claimed', 'merged', 'rejected'] as const).map((f) => (
              <button
                key={f}
                type="button"
                onClick={() => setOssStatusFilter(f)}
                className={cn(
                  'rounded-lg px-2.5 py-1.5 font-mono text-[11px] uppercase transition',
                  ossStatusFilter === f
                    ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950'
                    : 'border border-zinc-200 text-zinc-600 dark:border-zinc-800 dark:text-zinc-400'
                )}
              >
                {f}
              </button>
            ))}
          </div>
        )}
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
                              Deliverable Files &amp; Artifact
                            </div>
                            <ArtifactFilesViewer artifact={sub.deliverableArtifact} />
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
              subtitle="Claim an AI-maintained ticket, submit a real GitHub PR URL and/or code patch + summary for AI Maintainer review, and earn XP to cross 100 XP (L2 unlock)."
            />
            <div className="divide-y divide-zinc-200/80 px-6 dark:divide-zinc-800/80">
              {tickets.filter((t) => ossStatusFilter === 'all' || t.status === ossStatusFilter).length ===
              0 ? (
                <div className="py-6">
                  <EmptyState
                    title="No OSS tickets match filter"
                    description="Switch ticket status filter or refresh from API."
                  />
                </div>
              ) : (
                tickets
                  .filter((t) => ossStatusFilter === 'all' || t.status === ossStatusFilter)
                  .map((t) => {
                  const repo = repositories.find((r) => r.id === t.repoId);
                  const claimedByMe = t.claimedByActorId === effectiveJuror?.id;
                  const feedback = ossFeedbackByTicketId[t.id];
                  const reviewText = feedback?.notes ?? t.aiReviewNotes;
                  const reviewApproved =
                    feedback !== undefined ? feedback.approved : t.status === 'merged';
                  const prVal = (prUrls[t.id] ?? '').trim();
                  const patchVal = (patchContents[t.id] ?? '').trim();
                  const summaryVal = (ossSummaries[t.id] ?? '').trim();
                  const canSubmitTicket = Boolean(prVal || patchVal) && summaryVal.length >= 10;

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
                                  : t.status === 'rejected'
                                    ? 'rose'
                                    : t.status === 'submitted'
                                      ? 'amber'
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

                      {reviewText && (
                        <div
                          className={cn(
                            'space-y-1.5 rounded-xl border p-3.5 text-xs leading-relaxed',
                            reviewApproved
                              ? 'border-emerald-300 bg-emerald-50/50 text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-950/20 dark:text-emerald-200'
                              : 'border-rose-300 bg-rose-50/60 text-rose-900 dark:border-rose-500/30 dark:bg-rose-950/20 dark:text-rose-200'
                          )}
                        >
                          <div>
                            <span className="font-semibold">
                              {reviewApproved
                                ? 'AI Maintainer Review (Merged): '
                                : 'AI Maintainer Review (Changes Requested — Not Merged): '}
                            </span>
                            {reviewText}
                          </div>
                          {feedback?.checkedCriteria && feedback.checkedCriteria.length > 0 && (
                            <div className="font-mono text-[11px] opacity-85">
                              Criteria checked: {feedback.checkedCriteria.join(' | ')}
                            </div>
                          )}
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
                          <div className="w-full space-y-3 rounded-xl border border-zinc-200/80 bg-zinc-50/60 p-4 dark:border-zinc-800 dark:bg-zinc-950/40">
                            <div className="grid gap-3 md:grid-cols-2">
                              <div className="space-y-1.5">
                                <label className="block text-[11px] font-medium text-zinc-700 dark:text-zinc-300">
                                  GitHub PR URL (optional if pasting patch)
                                </label>
                                <input
                                  type="url"
                                  value={prUrls[t.id] ?? ''}
                                  onChange={(e) =>
                                    setPrUrls((prev) => ({ ...prev, [t.id]: e.target.value }))
                                  }
                                  placeholder="https://github.com/owner/repo/pull/42"
                                  className={cn(FIELD_CLASS, 'font-mono text-xs')}
                                />
                              </div>

                              <div className="space-y-1.5">
                                <label className="block text-[11px] font-medium text-zinc-700 dark:text-zinc-300">
                                  Implementation Summary (required, min 10 chars)
                                </label>
                                <input
                                  type="text"
                                  value={ossSummaries[t.id] ?? ''}
                                  onChange={(e) =>
                                    setOssSummaries((prev) => ({
                                      ...prev,
                                      [t.id]: e.target.value,
                                    }))
                                  }
                                  placeholder="Implemented boundary guard and added regression tests..."
                                  className={FIELD_CLASS}
                                />
                              </div>
                            </div>

                            <div className="space-y-1.5">
                              <div className="flex items-center justify-between gap-2">
                                <label className="block text-[11px] font-medium text-zinc-700 dark:text-zinc-300">
                                  Code Patch / Diff (optional if providing PR URL)
                                </label>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setPatchUploadTargetId(t.id);
                                    patchUploadRef.current?.click();
                                  }}
                                  className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 px-2 py-0.5 text-[10px] font-medium text-zinc-700 hover:bg-white dark:border-zinc-700 dark:text-zinc-300"
                                >
                                  <FileUp className="h-3 w-3" />
                                  <span>Upload Patch / File</span>
                                </button>
                              </div>
                              <textarea
                                rows={4}
                                value={patchContents[t.id] ?? ''}
                                onChange={(e) =>
                                  setPatchContents((prev) => ({
                                    ...prev,
                                    [t.id]: e.target.value,
                                  }))
                                }
                                placeholder={`--- a/src/handler.ts\n+++ b/src/handler.ts\n@@ -1,3 +1,6 @@\n+export function verifyInput(v: string) {\n+  if (!v) throw new Error('invalid');\n+}`}
                                className="w-full rounded-xl border border-zinc-200 bg-zinc-950 px-3.5 py-2.5 font-mono text-[11px] leading-relaxed text-zinc-100 placeholder:text-zinc-500 dark:border-zinc-800"
                              />
                            </div>

                            <div className="flex flex-wrap items-center justify-between gap-3">
                              <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
                                {!prVal && !patchVal
                                  ? 'Enter a GitHub PR URL or paste a code patch/diff.'
                                  : summaryVal.length < 10
                                    ? `Summary needs ${10 - summaryVal.length} more char${
                                        10 - summaryVal.length === 1 ? '' : 's'
                                      }.`
                                    : 'Ready for live AI Maintainer review.'}
                              </span>
                              <div className="flex flex-wrap items-center gap-2">
                                <button
                                  type="button"
                                  disabled={ossBusyId === t.id}
                                  onClick={() => handleReleaseTicket(t.id)}
                                  className="inline-flex items-center gap-1 rounded-xl border border-zinc-200 bg-white px-3 py-2 text-xs font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300"
                                >
                                  <RotateCcw className="h-3 w-3" />
                                  <span>Unclaim</span>
                                </button>
                                <button
                                  type="button"
                                  disabled={ossBusyId === t.id || !canSubmitTicket}
                                  onClick={() => handleSubmitTicket(t.id)}
                                  className="rounded-xl bg-emerald-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
                                >
                                  {ossBusyId === t.id ? 'AI Reviewing...' : 'Submit for AI Maintainer Review'}
                                </button>
                              </div>
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </Card>

          <input
            ref={patchUploadRef}
            type="file"
            accept=".patch,.diff,.ts,.tsx,.js,.py,.txt,.md"
            onChange={async (e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (!f || !patchUploadTargetId) return;
              const txt = await f.text();
              setPatchContents((prev) => ({ ...prev, [patchUploadTargetId]: txt }));
            }}
            className="hidden"
          />
        </div>
      )}
    </div>
  );
}

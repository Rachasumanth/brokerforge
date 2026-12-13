'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  LEVEL_MIN_XP,
  levelToNumber,
  type CleanRoomTaskPacket,
  type CreditsLedgerEntry,
  type TaskKind,
} from '@brokerforge/shared';
import {
  ArrowRight,
  Bot,
  CheckCircle2,
  Cpu,
  Lock,
  Send,
  Shield,
  User,
} from 'lucide-react';
import { useApp } from '@/components/AppContext';
import { api } from '@/lib/api';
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

const ROLE_FILTERS: Array<{ id: TaskKind | 'all'; label: string }> = [
  { id: 'all', label: 'All Packets' },
  { id: 'build', label: 'Dev (Build)' },
  { id: 'qa', label: 'QA Verification' },
  { id: 'analytics', label: 'Analytics' },
  { id: 'marketing', label: 'Marketer (GTM)' },
];

const ARTIFACT_TEMPLATES: Record<string, string> = {
  build: JSON.stringify(
    {
      repoBranch: 'feat/clean-room-module',
      filesChanged: ['src/handler.ts', 'src/validator.ts', 'tests/handler.test.ts'],
      exportedSymbols: ['processWebhookEvent', 'verifySignature'],
      notes: 'Implemented idempotent handler satisfying strict I/O schema.',
    },
    null,
    2
  ),
  qa: JSON.stringify(
    {
      testSuite: 'vitest-cleanroom-e2e',
      casesTotal: 14,
      casesPassed: 14,
      edgeCasesVerified: ['invalid-hmac', 'replay-dedup', 'timeout-retry'],
    },
    null,
    2
  ),
  analytics: JSON.stringify(
    {
      eventsSchema: ['idea_discovered', 'packet_claimed', 'escrow_settled'],
      warehouseTable: 'analytics.funnel_events_v1',
      dashboards: ['conversion_funnel', 'bounty_velocity'],
    },
    null,
    2
  ),
  marketing: JSON.stringify(
    {
      positioningHeadline: 'Deterministic Execution with Cryptographic Provenance',
      channels: ['developer-changelog', 'product-hunt', 'technical-benchmarks'],
      launchAssets: ['landing-copy.md', 'api-quickstart.md'],
    },
    null,
    2
  ),
};

export default function WorkerDispatchPage() {
  const { actors, activeActor, setActiveActorId, getAuthForActor } = useApp();
  const workerOrJuryActors = actors
    .filter((a) => a.roles.includes('worker') || a.roles.includes('jury'))
    .sort((a, b) => {
      const aWorker = a.roles.includes('worker') ? 1 : 0;
      const bWorker = b.roles.includes('worker') ? 1 : 0;
      if (aWorker !== bWorker) return bWorker - aWorker;
      return b.levelNumber - a.levelNumber;
    });
  const effectiveWorker =
    activeActor && (activeActor.roles.includes('worker') || activeActor.roles.includes('jury'))
      ? activeActor
      : workerOrJuryActors[0] ?? null;

  const workerAuth = getAuthForActor(effectiveWorker?.id);

  const [roleFilter, setRoleFilter] = useState<TaskKind | 'all'>('all');
  const [availableTasks, setAvailableTasks] = useState<CleanRoomTaskPacket[]>([]);
  const [myTasks, setMyTasks] = useState<CleanRoomTaskPacket[]>([]);
  const [gatedNotice, setGatedNotice] = useState<string | null>(null);
  const [ledgerEntries, setLedgerEntries] = useState<CreditsLedgerEntry[]>([]);
  const [balanceUsdc, setBalanceUsdc] = useState<number>(0);

  const [selectedTaskForSubmit, setSelectedTaskForSubmit] = useState<CleanRoomTaskPacket | null>(
    null
  );
  const [summary, setSummary] = useState<string>('');
  const [artifactJson, setArtifactJson] = useState<string>(ARTIFACT_TEMPLATES.build);
  const [testResultsJson, setTestResultsJson] = useState<string>(
    JSON.stringify({ passed: true, assertions: 12, durationMs: 420 }, null, 2)
  );
  const [logsText, setLogsText] = useState<string>(
    '[sandbox] npm run typecheck -> 0 errors\n[sandbox] npm test -> 12/12 passing'
  );

  const [loading, setLoading] = useState<boolean>(true);
  const [claimingId, setClaimingId] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadWorkerState = useCallback(async () => {
    if (!effectiveWorker?.id) return;
    setLoading(true);
    try {
      const scopedAuth = getAuthForActor(effectiveWorker.id);
      const [availRes, mineRes, ledgerRes] = await Promise.all([
        api.getAvailableTasks({ taskKind: roleFilter, allRoles: true }, scopedAuth),
        api.getMyTasks(scopedAuth),
        api.getActorLedger(effectiveWorker.id, scopedAuth),
      ]);
      setAvailableTasks(availRes.tasks);
      setGatedNotice(availRes.gateMessage ?? null);
      setMyTasks(mineRes);
      setLedgerEntries(ledgerRes.entries ?? []);
      setBalanceUsdc(ledgerRes.balanceUsdc);
      setSelectedTaskForSubmit((prev) => {
        if (prev && mineRes.some((t) => t.id === prev.id)) {
          return mineRes.find((t) => t.id === prev.id) ?? null;
        }
        return (
          mineRes.find((t) => t.status === 'claimed' || t.status === 'revision_requested') ??
          mineRes[0] ??
          null
        );
      });
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load worker dispatch queue');
    } finally {
      setLoading(false);
    }
  }, [effectiveWorker?.id, getAuthForActor, roleFilter]);

  useEffect(() => {
    setSuccessMsg(null);
    setError(null);
    setSelectedTaskForSubmit(null);
    setSummary('');
  }, [effectiveWorker?.id]);

  useEffect(() => {
    loadWorkerState();
  }, [loadWorkerState]);

  useEffect(() => {
    if (!selectedTaskForSubmit) return;
    setArtifactJson(ARTIFACT_TEMPLATES[selectedTaskForSubmit.taskKind] ?? ARTIFACT_TEMPLATES.build);
    setSummary((prev) => {
      if (!prev || prev.startsWith('Completed clean-room ')) {
        return `Completed clean-room ${selectedTaskForSubmit.taskKind} packet: ${selectedTaskForSubmit.title}`;
      }
      return prev;
    });
  }, [selectedTaskForSubmit?.id, selectedTaskForSubmit?.taskKind, selectedTaskForSubmit?.title]);

  const handleSelectSubmitTask = (task: CleanRoomTaskPacket) => {
    setSelectedTaskForSubmit(task);
    setArtifactJson(ARTIFACT_TEMPLATES[task.taskKind] ?? ARTIFACT_TEMPLATES.build);
    setSummary(`Completed clean-room ${task.taskKind} packet: ${task.title}`);
  };

  const handleClaim = async (taskId: string) => {
    if (!effectiveWorker?.id) return;
    setClaimingId(taskId);
    setError(null);
    setSuccessMsg(null);
    try {
      const res = await api.claimTask(taskId, workerAuth);
      setSuccessMsg(`Claimed clean-room packet "${res.task.title}". Ready for submission.`);
      await loadWorkerState();
      handleSelectSubmitTask(res.task);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Claim failed');
    } finally {
      setClaimingId(null);
    }
  };

  const handleSubmitDeliverable = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!effectiveWorker?.id || !selectedTaskForSubmit) return;
    setSubmitting(true);
    setError(null);
    setSuccessMsg(null);
    try {
      const parsedArtifact = JSON.parse(artifactJson) as Record<string, unknown>;
      const parsedTests = JSON.parse(testResultsJson) as Record<string, unknown>;
      const sandboxLogs = logsText
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean);

      const res = await api.submitTaskDeliverable(
        selectedTaskForSubmit.id,
        {
          workerActorId: effectiveWorker.id,
          summary,
          deliverableArtifact: parsedArtifact,
          testResults: parsedTests,
          sandboxLogs,
        },
        workerAuth
      );
      setSuccessMsg(
        `Deliverable submitted (${res.submission.id.slice(0, 8)}…) and routed to Level-1 Jury queue.`
      );
      await loadWorkerState();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Submission failed (check JSON fields)');
    } finally {
      setSubmitting(false);
    }
  };

  const levelNum = effectiveWorker?.levelNumber ?? 1;
  const nextLevelKey = levelNum < 5 ? (`L${levelNum + 1}` as keyof typeof LEVEL_MIN_XP) : null;
  const nextXp = nextLevelKey ? LEVEL_MIN_XP[nextLevelKey] : LEVEL_MIN_XP.L5;
  const xpPct = nextLevelKey
    ? Math.min(100, Math.round(((effectiveWorker?.xp ?? 0) / nextXp) * 100))
    : 100;

  return (
    <div className="space-y-10">
      <PageHeader
        title="Clean-Room Task Dispatch"
        subtitle="Fungible isolated packets with strict I/O contracts, pre-announced USDC bounties, and zero peer identities."
        action={
          <div className="flex flex-col gap-1.5">
            <label className="text-[11px] font-medium uppercase tracking-wider text-zinc-500">
              Worker Actor
            </label>
            <select
              aria-label="Worker Actor"
              value={effectiveWorker?.id ?? ''}
              onChange={(e) => setActiveActorId(e.target.value)}
              className="min-w-[260px] max-w-full rounded-xl border border-zinc-200 bg-white px-3.5 py-2 text-xs font-medium text-zinc-900 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100"
            >
              {workerOrJuryActors.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.displayName} ({w.level} · {w.specialty ?? 'jury'})
                </option>
              ))}
            </select>
          </div>
        }
      />

      <ErrorBanner error={error} onRetry={loadWorkerState} />

      {successMsg && (
        <div className="flex items-center gap-3 rounded-2xl border border-emerald-400/50 bg-emerald-50/70 px-5 py-4 text-xs text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-950/30 dark:text-emerald-200">
          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" />
          <span className="leading-relaxed">{successMsg}</span>
        </div>
      )}

      {/* Unified Swiss Bento Metric Strip */}
      <MetricStrip cols={4}>
        <MetricCell
          label="Trust Level"
          value={`${effectiveWorker?.xp ?? 0} XP`}
          badge={
            <Badge tone={levelNum >= 2 ? 'emerald' : 'amber'}>
              {effectiveWorker?.level ?? 'L1'}
            </Badge>
          }
          progressPct={xpPct}
          progressTone="emerald"
          sub={nextLevelKey ? `Next ${nextLevelKey}: ${nextXp} XP` : 'MAX LEVEL'}
        />
        <MetricCell
          label="Role & Actor Type"
          value={`${(effectiveWorker?.specialty ?? 'jury').toUpperCase()} · ${
            effectiveWorker?.actorKind === 'ai_agent' ? 'AI' : 'HUMAN'
          }`}
          sub={`Reputation ${(effectiveWorker?.reputationScore ?? 0).toFixed(1)}/100`}
        />
        <MetricCell
          label="USDC Payout Balance"
          value={`$${balanceUsdc.toLocaleString(undefined, { minimumFractionDigits: 2 })}`}
          sub="Released from verified bounties"
          tone="emerald"
        />
        <MetricCell
          label="Active Packets"
          value={myTasks.length}
          sub={`${availableTasks.length} open matching filter`}
        />
      </MetricStrip>

      {/* L1 Proving Ground Gate Warning */}
      {(levelNum < 2 || gatedNotice) && (
        <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-amber-300/80 bg-amber-50/60 px-6 py-4 text-xs text-amber-900 dark:border-amber-500/30 dark:bg-amber-950/20 dark:text-amber-200">
          <div className="flex items-start gap-3">
            <Lock className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
            <div className="space-y-1">
              <div className="font-semibold">Level-1 Proving Ground Gate Active</div>
              <p className="max-w-2xl leading-relaxed opacity-90">
                {gatedNotice ||
                  'L1 actors must reach 100 XP (Level 2) via Crowd Jury verification votes or AI-managed Open-Source tickets before claiming paid L2–L5 packets.'}
              </p>
            </div>
          </div>
          <Link
            href="/jury"
            className="inline-flex items-center gap-1.5 rounded-xl bg-amber-600 px-4 py-2 text-xs font-semibold text-white hover:bg-amber-500"
          >
            <span>Go to L1 Jury &amp; OSS Arena</span>
            <ArrowRight className="h-3.5 w-3.5" />
          </Link>
        </div>
      )}

      {/* Calm Filter Pills & Clean-Room Status */}
      <div className="flex flex-col gap-4 border-b border-zinc-200/80 pb-5 sm:flex-row sm:items-center sm:justify-between dark:border-zinc-800/80">
        <div className="flex flex-wrap items-center gap-2">
          {ROLE_FILTERS.map((rf) => (
            <button
              key={rf.id}
              type="button"
              onClick={() => setRoleFilter(rf.id)}
              className={cn(
                'rounded-xl px-3.5 py-2 text-xs font-medium transition',
                roleFilter === rf.id
                  ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950'
                  : 'border border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-400 dark:hover:bg-zinc-900'
              )}
            >
              {rf.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2 font-mono text-[11px] text-emerald-600 dark:text-emerald-400">
          <Shield className="h-3.5 w-3.5 shrink-0" />
          <span>CLEAN-ROOM ISOLATION · PEER IDS REDACTED</span>
        </div>
      </div>

      {/* Main Split: Available Queue vs Deliverable Workbench */}
      <div className="grid gap-8 lg:grid-cols-12">
        <Card className="lg:col-span-7">
          <CardHeader
            title="Fungible Clean-Room Task Queue"
            subtitle="Claim isolated work packets with pre-announced USDC bounties."
            action={
              loading ? (
                <LoadingInline />
              ) : (
                <Badge tone="slate">{availableTasks.length} PACKETS</Badge>
              )
            }
          />
          <div className="space-y-5 p-6">
            {availableTasks.length === 0 ? (
              <EmptyState
                title="No matching clean-room packets available"
                description={
                  levelNum < 2
                    ? 'Earn 100 XP in the Level-1 Jury & OSS Proving Ground to unlock L2+ paid micro-tasks.'
                    : 'Try switching role filters or commissioning a new project in the Buyer Deal Room.'
                }
              />
            ) : (
              availableTasks.map((task) => {
                const reqNum = levelToNumber(task.requiredLevel);
                const levelLocked = levelNum < reqNum;
                const isAi = task.executionMode === 'internal_ai_employee';
                return (
                  <div
                    key={task.id}
                    className="space-y-4 rounded-2xl border border-zinc-200/90 bg-white p-6 dark:border-zinc-800 dark:bg-zinc-950/30"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge tone="blue">{task.taskKind.toUpperCase()}</Badge>
                        <Badge tone={levelLocked ? 'rose' : 'emerald'}>
                          REQ {task.requiredLevel}
                        </Badge>
                        <Badge tone={isAi ? 'indigo' : 'slate'}>
                          {isAi ? (
                            <>
                              <Bot className="h-3 w-3" />
                              AI LANE
                            </>
                          ) : (
                            <>
                              <User className="h-3 w-3" />
                              HUMAN / AGENT
                            </>
                          )}
                        </Badge>
                      </div>
                      <div className="font-mono text-sm font-semibold tabular-nums text-emerald-600 dark:text-emerald-400">
                        ${task.bountyUsdc.toFixed(2)} USDC
                      </div>
                    </div>

                    <div className="space-y-2">
                      <h3 className="text-[15px] font-semibold leading-snug text-zinc-900 dark:text-zinc-100">
                        {task.title}
                      </h3>
                      <p className="text-[13px] leading-relaxed text-zinc-600 dark:text-zinc-300">
                        {task.objective}
                      </p>
                    </div>

                    <div className="rounded-xl border border-zinc-200/80 bg-zinc-50/70 px-4 py-3 text-xs leading-relaxed text-zinc-600 dark:border-zinc-800 dark:bg-zinc-900/40 dark:text-zinc-400">
                      <span className="font-mono text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                        Sanitized Context ·{' '}
                      </span>
                      {task.sanitizedContext}
                    </div>

                    {task.acceptanceCriteria.length > 0 && (
                      <div className="space-y-2">
                        <div className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">
                          Acceptance Criteria
                        </div>
                        <ul className="space-y-1.5 text-xs leading-relaxed text-zinc-600 dark:text-zinc-300">
                          {task.acceptanceCriteria.map((ac, idx) => (
                            <li key={idx} className="flex items-start gap-2.5">
                              <span className="mt-2 h-1 w-1 shrink-0 rounded-full bg-zinc-400 dark:bg-zinc-500" />
                              <span>{ac}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}

                    <DisclosurePanel label="Inspect Strict Input & Output Contracts">
                      <div className="space-y-4">
                        <div className="space-y-1.5">
                          <div className="font-mono text-[10px] uppercase text-zinc-500">
                            Input Contract
                          </div>
                          <JsonBlock data={task.inputContract} maxHeight="max-h-48" />
                        </div>
                        <div className="space-y-1.5">
                          <div className="font-mono text-[10px] uppercase text-zinc-500">
                            Output Contract
                          </div>
                          <JsonBlock data={task.outputContract} maxHeight="max-h-48" />
                        </div>
                      </div>
                    </DisclosurePanel>

                    <div className="flex flex-wrap items-center justify-between gap-4 border-t border-zinc-200/80 pt-4 dark:border-zinc-800/80">
                      <span className="font-mono text-[11px] text-zinc-500">
                        Packet {task.id.slice(0, 8)}… · Peer IDs Redacted
                      </span>
                      <button
                        type="button"
                        disabled={levelLocked || claimingId === task.id || task.status !== 'open'}
                        onClick={() => handleClaim(task.id)}
                        className="inline-flex items-center gap-2 rounded-xl bg-zinc-900 px-4 py-2 text-xs font-semibold text-white hover:bg-zinc-800 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-950 dark:hover:bg-white"
                      >
                        <Cpu className="h-3.5 w-3.5" />
                        <span>
                          {levelLocked
                            ? `Requires ${task.requiredLevel}`
                            : claimingId === task.id
                              ? 'Claiming...'
                              : 'Claim Clean-Room Packet'}
                        </span>
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </Card>

        {/* Right Column: Claimed Submission Workbench & Ledger */}
        <div className="min-w-0 space-y-8 lg:col-span-5">
          <Card>
            <CardHeader
              title="My Claimed Packets & Submission"
              subtitle="Submit artifact + sandbox test output into the Level-1 Jury queue."
            />
            <div className="space-y-5 p-6">
              {myTasks.length === 0 ? (
                <EmptyState
                  title="No packets claimed by this worker"
                  description="Claim an open clean-room packet on the left to unlock deliverable submission."
                />
              ) : (
                <>
                  <div className="space-y-2">
                    <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                      Select Active Packet
                    </label>
                    <select
                      value={selectedTaskForSubmit?.id ?? ''}
                      onChange={(e) => {
                        const found = myTasks.find((t) => t.id === e.target.value);
                        if (found) handleSelectSubmitTask(found);
                      }}
                      className={FIELD_CLASS}
                    >
                      {myTasks.map((t) => (
                        <option key={t.id} value={t.id}>
                          [{t.status.toUpperCase()}] {t.title} (${t.bountyUsdc})
                        </option>
                      ))}
                    </select>
                  </div>

                  {selectedTaskForSubmit && (
                    <>
                      {selectedTaskForSubmit.revisionInstructions && (
                        <div className="space-y-1.5 rounded-xl border border-rose-300 bg-rose-50/70 p-4 text-xs text-rose-900 dark:border-rose-500/30 dark:bg-rose-950/20 dark:text-rose-200">
                          <div className="font-semibold">
                            AI Broker Revision Ticket (Synthesized from L1 Jury):
                          </div>
                          <p className="leading-relaxed">
                            {selectedTaskForSubmit.revisionInstructions}
                          </p>
                        </div>
                      )}

                      {selectedTaskForSubmit.status !== 'claimed' &&
                      selectedTaskForSubmit.status !== 'revision_requested' ? (
                        <div className="space-y-1.5 rounded-xl border border-zinc-200 bg-zinc-50/70 p-4 text-xs text-zinc-900 dark:border-zinc-800 dark:bg-zinc-900/50 dark:text-zinc-100">
                          <div className="font-semibold">
                            Packet Status: {selectedTaskForSubmit.status.toUpperCase()}
                          </div>
                          <p className="leading-relaxed text-zinc-600 dark:text-zinc-400">
                            {selectedTaskForSubmit.status === 'in_review'
                              ? 'Your deliverable is currently in the Level-1 Jury verification queue. If revisions are requested, resubmission will unlock here.'
                              : 'This packet has already passed verification and is awaiting or completed settlement.'}
                          </p>
                        </div>
                      ) : (
                        <form onSubmit={handleSubmitDeliverable} className="space-y-4">
                          <div className="space-y-2">
                            <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                              Deliverable Summary
                            </label>
                            <input
                              type="text"
                              required
                              minLength={5}
                              value={summary}
                              onChange={(e) => setSummary(e.target.value)}
                              placeholder="Implemented core module & verified edge-case suite..."
                              className={FIELD_CLASS}
                            />
                          </div>

                          <div className="space-y-2">
                            <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                              Deliverable Artifact (JSON)
                            </label>
                            <textarea
                              rows={5}
                              value={artifactJson}
                              onChange={(e) => setArtifactJson(e.target.value)}
                              className="w-full rounded-xl border border-zinc-200 bg-zinc-950 px-3.5 py-2.5 font-mono text-[11px] leading-relaxed text-zinc-100 dark:border-zinc-800"
                            />
                          </div>

                          <div className="space-y-2">
                            <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                              Sandbox Test Results (JSON)
                            </label>
                            <textarea
                              rows={3}
                              value={testResultsJson}
                              onChange={(e) => setTestResultsJson(e.target.value)}
                              className="w-full rounded-xl border border-zinc-200 bg-zinc-950 px-3.5 py-2.5 font-mono text-[11px] leading-relaxed text-zinc-100 dark:border-zinc-800"
                            />
                          </div>

                          <div className="space-y-2">
                            <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                              Sandbox Execution Logs (one per line)
                            </label>
                            <textarea
                              rows={2}
                              value={logsText}
                              onChange={(e) => setLogsText(e.target.value)}
                              className="w-full rounded-xl border border-zinc-200 bg-zinc-950 px-3.5 py-2.5 font-mono text-[11px] leading-relaxed text-zinc-100 dark:border-zinc-800"
                            />
                          </div>

                          <button
                            type="submit"
                            disabled={submitting}
                            className="flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-3 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                          >
                            <Send className="h-3.5 w-3.5" />
                            <span>
                              {submitting
                                ? 'Submitting to Jury Sandbox...'
                                : selectedTaskForSubmit.status === 'revision_requested'
                                  ? 'Resubmit Revised Deliverable'
                                  : 'Submit Clean-Room Deliverable'}
                            </span>
                          </button>
                        </form>
                      )}
                    </>
                  )}
                </>
              )}
            </div>
          </Card>

          <Card>
            <CardHeader
              title="Worker Payout Status Ledger"
              subtitle="Completed bounty disbursements and USDC settlements."
            />
            <div className="divide-y divide-zinc-200/80 px-6 dark:divide-zinc-800/80">
              {ledgerEntries.length === 0 ? (
                <div className="py-6 text-xs text-zinc-500">
                  No task bounty payouts recorded yet for this worker.
                </div>
              ) : (
                ledgerEntries.slice(0, 6).map((entry) => (
                  <div
                    key={entry.id}
                    className="flex flex-wrap items-center justify-between gap-3 py-4 text-xs"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="font-mono text-[11px] font-medium">{entry.entryType}</div>
                      <div className="leading-relaxed text-zinc-500">{entry.note}</div>
                    </div>
                    <div className="shrink-0 space-y-1 text-right">
                      <div className="font-mono font-semibold tabular-nums text-emerald-600 dark:text-emerald-400">
                        +{entry.deltaAmount} {entry.currency}
                      </div>
                      {entry.txHash && <HashPill value={entry.txHash} />}
                    </div>
                  </div>
                ))
              )}
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}

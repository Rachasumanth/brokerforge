'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import {
  LEVEL_MIN_XP,
  levelToNumber,
  type CleanRoomTaskPacket,
  type CreditsLedgerEntry,
  type TaskKind,
  type TaskSubmission,
} from '@brokerforge/shared';
import {
  ArrowRight,
  Bot,
  CheckCircle2,
  Cpu,
  FileUp,
  Lock,
  Play,
  RotateCcw,
  Search,
  Send,
  Shield,
  Terminal,
  User,
} from 'lucide-react';
import { useApp } from '@/components/AppContext';
import { api, type SandboxVerificationResponse } from '@/lib/api';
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
      files: {
        'src/handler.ts': [
          'export interface WebhookEnvelope {',
          '  eventId: string;',
          '  eventType: string;',
          '  timestampMs: number;',
          '  payload: Record<string, unknown>;',
          '}',
          '',
          'export interface ValidationOutcome {',
          '  accepted: boolean;',
          '  reason?: string;',
          '  normalizedType?: string;',
          '}',
          '',
          'export function processWebhookEvent(',
          '  envelope: WebhookEnvelope,',
          '  seenIds: Set<string>,',
          '  maxAgeMs = 300_000,',
          '  nowMs = Date.now()',
          '): ValidationOutcome {',
          '  if (!envelope.eventId || envelope.eventId.trim().length < 3) {',
          '    return { accepted: false, reason: "missing_event_id" };',
          '  }',
          '  if (seenIds.has(envelope.eventId)) {',
          '    return { accepted: false, reason: "duplicate_replay" };',
          '  }',
          '  if (nowMs - envelope.timestampMs > maxAgeMs) {',
          '    return { accepted: false, reason: "stale_timestamp" };',
          '  }',
          '  seenIds.add(envelope.eventId);',
          '  return {',
          '    accepted: true,',
          '    normalizedType: envelope.eventType.trim().toLowerCase(),',
          '  };',
          '}',
        ].join('\n'),
        'src/handler.test.ts': [
          "import { describe, expect, it } from 'vitest';",
          "import { processWebhookEvent } from './handler.js';",
          '',
          "describe('processWebhookEvent', () => {",
          "  it('accepts a valid fresh event and normalizes eventType', () => {",
          '    const seen = new Set<string>();',
          '    const res = processWebhookEvent(',
          '      { eventId: "evt_001", eventType: "Invoice.Paid", timestampMs: 10_000, payload: { amount: 42 } },',
          '      seen,',
          '      300_000,',
          '      15_000',
          '    );',
          '    expect(res.accepted).toBe(true);',
          '    expect(res.normalizedType).toBe("invoice.paid");',
          '  });',
          '',
          "  it('rejects duplicate replay event IDs', () => {",
          '    const seen = new Set<string>(["evt_001"]);',
          '    const res = processWebhookEvent(',
          '      { eventId: "evt_001", eventType: "invoice.paid", timestampMs: 10_000, payload: {} },',
          '      seen,',
          '      300_000,',
          '      15_000',
          '    );',
          '    expect(res.accepted).toBe(false);',
          '    expect(res.reason).toBe("duplicate_replay");',
          '  });',
          '',
          "  it('rejects stale timestamps beyond maxAgeMs', () => {",
          '    const seen = new Set<string>();',
          '    const res = processWebhookEvent(',
          '      { eventId: "evt_002", eventType: "invoice.paid", timestampMs: 1_000, payload: {} },',
          '      seen,',
          '      5_000,',
          '      20_000',
          '    );',
          '    expect(res.accepted).toBe(false);',
          '    expect(res.reason).toBe("stale_timestamp");',
          '  });',
          '});',
        ].join('\n'),
      },
      notes: 'Implemented idempotent clean-room webhook handler and unit test suite.',
    },
    null,
    2
  ),
  qa: JSON.stringify(
    {
      testFiles: {
        'src/contract.qa.test.ts': [
          "import { describe, expect, it } from 'vitest';",
          '',
          'function validateContractPayload(input: {',
          '  id?: string;',
          '  amount?: number;',
          '  currency?: string;',
          '}): { ok: boolean; errors: string[] } {',
          '  const errors: string[] = [];',
          '  if (!input.id || input.id.trim().length === 0) errors.push("id_required");',
          '  if (typeof input.amount !== "number" || !Number.isFinite(input.amount) || input.amount <= 0) {',
          '    errors.push("positive_amount_required");',
          '  }',
          '  if (input.currency !== "USDC" && input.currency !== "CREDITS") {',
          '    errors.push("unsupported_currency");',
          '  }',
          '  return { ok: errors.length === 0, errors };',
          '}',
          '',
          "describe('Clean-Room QA Boundary Verification', () => {",
          "  it('passes valid settlement contract payloads', () => {",
          '    const res = validateContractPayload({ id: "pkt-101", amount: 250, currency: "USDC" });',
          '    expect(res.ok).toBe(true);',
          '    expect(res.errors.length).toBe(0);',
          '  });',
          '',
          "  it('rejects negative amounts and missing identifiers', () => {",
          '    const res = validateContractPayload({ id: "", amount: -10, currency: "USDC" });',
          '    expect(res.ok).toBe(false);',
          '    expect(res.errors.length).toBe(2);',
          '  });',
          '',
          "  it('rejects unsupported currencies', () => {",
          '    const res = validateContractPayload({ id: "pkt-102", amount: 100, currency: "BTC" });',
          '    expect(res.ok).toBe(false);',
          '    expect(res.errors[0]).toBe("unsupported_currency");',
          '  });',
          '});',
        ].join('\n'),
      },
      testVectors: [
        { id: 'QA-1', case: 'valid_usdc_payload', expectedOk: true },
        { id: 'QA-2', case: 'negative_amount_rejected', expectedOk: false },
        { id: 'QA-3', case: 'unsupported_currency_rejected', expectedOk: false },
      ],
    },
    null,
    2
  ),
  analytics: JSON.stringify(
    {
      eventSchema: [
        {
          eventName: 'cleanroom_packet_verified',
          properties: {
            packetId: 'string',
            taskKind: 'string',
            durationMs: 'number',
            passed: 'boolean',
          },
          piiAllowed: false,
        },
        {
          eventName: 'escrow_settlement_completed',
          properties: {
            projectId: 'string',
            amountUsdc: 'number',
            taskCount: 'number',
          },
          piiAllowed: false,
        },
      ],
      sqlKpis: [
        "SELECT DATE_TRUNC('day', created_at) AS day, COUNT(*) AS verified_packets, PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY duration_ms) AS p95_sandbox_ms FROM cleanroom_telemetry_events WHERE event_name = 'cleanroom_packet_verified' GROUP BY 1 ORDER BY 1 DESC;",
        "SELECT task_kind, ROUND(AVG(CASE WHEN passed THEN 1.0 ELSE 0.0 END) * 100, 2) AS pass_rate_pct FROM cleanroom_telemetry_events GROUP BY task_kind;",
      ],
      alertThresholds: {
        p95SandboxDurationMsMax: 3500,
        minPassRatePct: 92,
        maxQueueLagMinutes: 15,
      },
    },
    null,
    2
  ),
  marketing: JSON.stringify(
    {
      positioningHeadline: 'Deterministic Execution with Cryptographic Provenance',
      landingCopyMarkdown: [
        '# Deterministic Clean-Room Execution',
        '',
        'Ship verifiable software modules with isolated TypeScript sandboxes, weighted peer consensus, and on-chain IP provenance deeds.',
        '',
        '## Key Capabilities',
        '- Strict input/output contract validation before jury routing',
        '- Isolated Node sandbox verification with real exit codes and execution logs',
        '- Atomic USDC escrow release tied to ERC-721 provenance minting',
      ].join('\n'),
      quickstartCurl: [
        'curl -sS -X POST https://api.brokerforge.dev/v1/execute -H "Content-Type: application/json" -d \'{"packetId":"pkt_01","dryRun":true}\'',
      ],
      launchChecklist: [
        'Publish interactive OpenAPI quickstart docs',
        'Enable self-serve clean-room sandbox trial',
        'Instrument non-PII funnel telemetry events',
      ],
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
  const [taskSearch, setTaskSearch] = useState<string>('');
  const [sortBy, setSortBy] = useState<'newest' | 'bounty_desc'>('newest');
  const [availableTasks, setAvailableTasks] = useState<CleanRoomTaskPacket[]>([]);
  const [myTasks, setMyTasks] = useState<CleanRoomTaskPacket[]>([]);
  const [submissionsByTaskId, setSubmissionsByTaskId] = useState<Record<string, TaskSubmission[]>>({});
  const [gatedNotice, setGatedNotice] = useState<string | null>(null);
  const [ledgerEntries, setLedgerEntries] = useState<CreditsLedgerEntry[]>([]);
  const [balanceUsdc, setBalanceUsdc] = useState<number>(0);
  const codeUploadRef = useRef<HTMLInputElement | null>(null);
  const [releasingId, setReleasingId] = useState<string | null>(null);

  const [selectedTaskForSubmit, setSelectedTaskForSubmit] = useState<CleanRoomTaskPacket | null>(
    null
  );
  const [summary, setSummary] = useState<string>('');
  const [artifactJson, setArtifactJson] = useState<string>(ARTIFACT_TEMPLATES.build);

  const [loading, setLoading] = useState<boolean>(true);
  const [claimingId, setClaimingId] = useState<string | null>(null);
  const [verifyingSandbox, setVerifyingSandbox] = useState<boolean>(false);
  const [sandboxRun, setSandboxRun] = useState<{
    taskId: string;
    result: SandboxVerificationResponse;
  } | null>(null);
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
        api.getMyTasksWithSubmissions(scopedAuth),
        api.getActorLedger(effectiveWorker.id, scopedAuth),
      ]);
      setAvailableTasks(availRes.tasks);
      setGatedNotice(availRes.gateMessage ?? null);
      setMyTasks(mineRes.tasks);
      setSubmissionsByTaskId(mineRes.submissionsByTaskId ?? {});
      setLedgerEntries(ledgerRes.entries ?? []);
      setBalanceUsdc(ledgerRes.balanceUsdc);
      setSelectedTaskForSubmit((prev) => {
        if (prev && mineRes.tasks.some((t) => t.id === prev.id)) {
          return mineRes.tasks.find((t) => t.id === prev.id) ?? null;
        }
        return (
          mineRes.tasks.find((t) => t.status === 'claimed' || t.status === 'revision_requested') ??
          mineRes.tasks[0] ??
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
    setSandboxRun(null);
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
    setSandboxRun(null);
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

  const handleRunSandboxVerification = async () => {
    if (!effectiveWorker?.id || !selectedTaskForSubmit) return;
    setError(null);
    setSuccessMsg(null);
    let parsedArtifact: Record<string, unknown>;
    try {
      const parsed = JSON.parse(artifactJson);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        setError('Deliverable Artifact JSON must be an object.');
        return;
      }
      parsedArtifact = parsed as Record<string, unknown>;
    } catch {
      setError('Deliverable Artifact contains invalid JSON syntax.');
      return;
    }

    setVerifyingSandbox(true);
    try {
      const res = await api.verifyTaskSandbox(
        selectedTaskForSubmit.id,
        parsedArtifact,
        workerAuth
      );
      setSandboxRun({ taskId: selectedTaskForSubmit.id, result: res });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sandbox verification failed');
    } finally {
      setVerifyingSandbox(false);
    }
  };

  const handleSubmitDeliverable = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!effectiveWorker?.id || !selectedTaskForSubmit) return;
    setError(null);
    setSuccessMsg(null);
    let parsedArtifact: Record<string, unknown>;
    try {
      const parsed = JSON.parse(artifactJson);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        setError('Deliverable Artifact JSON must be an object.');
        return;
      }
      parsedArtifact = parsed as Record<string, unknown>;
    } catch {
      setError('Deliverable Artifact contains invalid JSON syntax.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await api.submitTaskDeliverable(
        selectedTaskForSubmit.id,
        {
          workerActorId: effectiveWorker.id,
          summary,
          deliverableArtifact: parsedArtifact,
        },
        workerAuth
      );
      if (res.sandbox) {
        setSandboxRun({ taskId: selectedTaskForSubmit.id, result: res.sandbox });
      }
      setSuccessMsg(
        `Deliverable submitted (${res.submission.id.slice(0, 8)}…) · Server sandbox ${
          res.sandbox?.passed ? 'PASSED' : 'FAILED'
        }${res.sandbox ? ` (exit ${res.sandbox.exitCode}, ${res.sandbox.durationMs}ms)` : ''} and routed to Level-1 Jury queue.`
      );
      await loadWorkerState();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Submission failed');
    } finally {
      setSubmitting(false);
    }
  };

  const handleReleaseTask = async (taskId: string) => {
    if (!effectiveWorker?.id) return;
    setReleasingId(taskId);
    setError(null);
    try {
      await api.releaseTask(taskId, workerAuth);
      setSuccessMsg('Packet released back into the open queue.');
      setSelectedTaskForSubmit(null);
      await loadWorkerState();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not release packet');
    } finally {
      setReleasingId(null);
    }
  };

  const handleUploadCodeFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setError(null);
    try {
      let currentObj: Record<string, unknown> = {};
      try {
        const parsed = JSON.parse(artifactJson);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          currentObj = parsed as Record<string, unknown>;
        }
      } catch {
        currentObj = {};
      }
      const nextFiles: Record<string, string> = {
        ...((currentObj.files as Record<string, string> | undefined) ?? {}),
      };
      const nextTests: Record<string, string> = {
        ...((currentObj.testFiles as Record<string, string> | undefined) ?? {}),
      };
      for (const file of Array.from(fileList)) {
        const content = await file.text();
        if (file.name.includes('.test.') || file.name.includes('.spec.')) {
          nextTests[file.name] = content;
        } else {
          nextFiles[file.name] = content;
        }
      }
      const updated = {
        ...currentObj,
        ...(Object.keys(nextFiles).length > 0 ? { files: nextFiles } : {}),
        ...(Object.keys(nextTests).length > 0 ? { testFiles: nextTests } : {}),
      };
      setArtifactJson(JSON.stringify(updated, null, 2));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed reading uploaded code files');
    }
  };

  const filteredAvailableTasks = availableTasks
    .filter((t) => {
      const q = taskSearch.trim().toLowerCase();
      if (!q) return true;
      return `${t.title} ${t.objective} ${t.taskKind}`.toLowerCase().includes(q);
    })
    .sort((a, b) => (sortBy === 'bounty_desc' ? b.bountyUsdc - a.bountyUsdc : 0));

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

        <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-emerald-600 dark:text-emerald-400">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-zinc-400" />
            <input
              type="text"
              value={taskSearch}
              onChange={(e) => setTaskSearch(e.target.value)}
              placeholder="Search packets..."
              className="rounded-xl border border-zinc-200 bg-white py-1.5 pl-8 pr-3 font-sans text-xs text-zinc-800 placeholder:text-zinc-400 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-200"
            />
          </div>
          <select
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as 'newest' | 'bounty_desc')}
            aria-label="Sort packets"
            className="rounded-xl border border-zinc-200 bg-white px-2.5 py-1.5 font-sans text-xs text-zinc-700 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-200"
          >
            <option value="newest">Newest</option>
            <option value="bounty_desc">Highest Bounty</option>
          </select>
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
            {filteredAvailableTasks.length === 0 ? (
              <EmptyState
                title="No matching clean-room packets available"
                description={
                  levelNum < 2
                    ? 'Earn 100 XP in the Level-1 Jury & OSS Proving Ground to unlock L2+ paid micro-tasks.'
                    : 'Try switching role filters, clearing search, or commissioning a new project in the Buyer Deal Room.'
                }
              />
            ) : (
              filteredAvailableTasks.map((task) => {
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
              subtitle="Verify your deliverable in the isolated server sandbox and submit to the Level-1 Jury queue."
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
                      {selectedTaskForSubmit && (
                        <div className="flex justify-end">
                          {(selectedTaskForSubmit.status === 'claimed' ||
                            selectedTaskForSubmit.status === 'revision_requested') && (
                            <button
                              type="button"
                              disabled={releasingId === selectedTaskForSubmit.id}
                              onClick={() => handleReleaseTask(selectedTaskForSubmit.id)}
                              className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 px-2.5 py-1 text-[11px] text-zinc-600 hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-900"
                            >
                              <RotateCcw className="h-3 w-3" />
                              <span>
                                {releasingId === selectedTaskForSubmit.id
                                  ? 'Releasing...'
                                  : 'Unclaim / Release Packet'}
                              </span>
                            </button>
                          )}
                        </div>
                      )}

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
                            <div className="flex items-center justify-between gap-2">
                              <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                                Deliverable Artifact (JSON / Code Files)
                              </label>
                              <input
                                ref={codeUploadRef}
                                type="file"
                                multiple
                                accept=".ts,.tsx,.js,.jsx,.py,.go,.rs,.sol,.sql,.json,.md,.txt"
                                onChange={(e) => {
                                  handleUploadCodeFiles(e.target.files);
                                  e.target.value = '';
                                }}
                                className="hidden"
                              />
                              <button
                                type="button"
                                onClick={() => codeUploadRef.current?.click()}
                                className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 px-2.5 py-1 text-[11px] font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-900"
                              >
                                <FileUp className="h-3 w-3" />
                                <span>Upload Code Files</span>
                              </button>
                            </div>
                            <textarea
                              rows={10}
                              value={artifactJson}
                              onChange={(e) => setArtifactJson(e.target.value)}
                              className="w-full rounded-xl border border-zinc-200 bg-zinc-950 px-3.5 py-2.5 font-mono text-[11px] leading-relaxed text-zinc-100 dark:border-zinc-800"
                            />
                          </div>

                          <div className="grid gap-3 sm:grid-cols-2">
                            <button
                              type="button"
                              disabled={verifyingSandbox || submitting}
                              onClick={handleRunSandboxVerification}
                              className="flex w-full items-center justify-center gap-2 rounded-xl border border-zinc-300 bg-zinc-100 px-4 py-3 text-xs font-semibold text-zinc-900 transition hover:bg-zinc-200 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:hover:bg-zinc-800"
                            >
                              <Play className="h-3.5 w-3.5" />
                              <span>
                                {verifyingSandbox ? 'Running Sandbox...' : 'Run Sandbox Verification'}
                              </span>
                            </button>

                            <button
                              type="submit"
                              disabled={submitting || verifyingSandbox}
                              className="flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-3 text-xs font-semibold text-white transition hover:bg-emerald-500 disabled:opacity-50"
                            >
                              <Send className="h-3.5 w-3.5" />
                              <span>
                                {submitting
                                  ? 'Verifying & Submitting...'
                                  : selectedTaskForSubmit.status === 'revision_requested'
                                    ? 'Resubmit Revised Deliverable'
                                    : 'Submit Clean-Room Deliverable'}
                              </span>
                            </button>
                          </div>
                        </form>
                      )}

                      {(submissionsByTaskId[selectedTaskForSubmit.id]?.length ?? 0) > 0 && (
                        <div className="space-y-2.5 border-t border-zinc-200/80 pt-4 dark:border-zinc-800/80">
                          <div className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">
                            Submission History ({submissionsByTaskId[selectedTaskForSubmit.id].length})
                          </div>
                          {submissionsByTaskId[selectedTaskForSubmit.id].map((sub) => (
                            <div
                              key={sub.id}
                              className="space-y-2 rounded-xl border border-zinc-200/80 bg-zinc-50/50 p-3.5 text-xs dark:border-zinc-800 dark:bg-zinc-950/40"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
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
                                <HashPill label="Artifact" value={sub.artifactHash} />
                              </div>
                              <p className="text-zinc-700 dark:text-zinc-300">{sub.summary}</p>
                            </div>
                          ))}
                        </div>
                      )}

                      {sandboxRun && sandboxRun.taskId === selectedTaskForSubmit.id && (
                        <div
                          className={cn(
                            'space-y-3 rounded-2xl border p-4 text-xs',
                            sandboxRun.result.passed
                              ? 'border-emerald-400/50 bg-emerald-50/40 dark:border-emerald-500/30 dark:bg-emerald-950/20'
                              : 'border-rose-400/50 bg-rose-50/40 dark:border-rose-500/30 dark:bg-rose-950/20'
                          )}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2 font-semibold text-zinc-900 dark:text-zinc-100">
                              <Terminal className="h-3.5 w-3.5" />
                              <span>Live Server Sandbox Verification</span>
                            </div>
                            <div className="flex flex-wrap items-center gap-2">
                              <Badge tone={sandboxRun.result.passed ? 'emerald' : 'rose'}>
                                {sandboxRun.result.passed ? 'PASSED' : 'FAILED'}
                              </Badge>
                              <Badge tone="slate">exitCode {sandboxRun.result.exitCode}</Badge>
                              <Badge tone="slate">{sandboxRun.result.durationMs} ms</Badge>
                            </div>
                          </div>

                          <p className="leading-relaxed text-zinc-700 dark:text-zinc-300">
                            {sandboxRun.result.summary}
                          </p>

                          <div className="space-y-1.5">
                            <div className="flex items-center justify-between font-mono text-[10px] uppercase tracking-wider text-zinc-500">
                              <span>Sandbox Execution Logs</span>
                              <span>Run {sandboxRun.result.runId.slice(0, 8)}…</span>
                            </div>
                            <pre className="max-h-48 overflow-y-auto whitespace-pre-wrap break-words rounded-xl border border-zinc-200 bg-zinc-950 p-3 font-mono text-[11px] leading-relaxed text-zinc-200 dark:border-zinc-800">
                              {sandboxRun.result.logs.length > 0
                                ? sandboxRun.result.logs.join('\n')
                                : '(no logs emitted)'}
                            </pre>
                          </div>

                          <DisclosurePanel label="Inspect Server Test Results">
                            <JsonBlock data={sandboxRun.result.testResults} maxHeight="max-h-48" />
                          </DisclosurePanel>
                        </div>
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

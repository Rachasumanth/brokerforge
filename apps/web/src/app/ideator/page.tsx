'use client';

import React, { useCallback, useEffect, useState } from 'react';
import type { CreditsLedgerEntry, VaultIdea } from '@brokerforge/shared';
import { CheckCircle2, ShieldAlert, Sparkles } from 'lucide-react';
import { useApp } from '@/components/AppContext';
import { api, SubmitIdeaResponse } from '@/lib/api';
import {
  Badge,
  Card,
  CardHeader,
  EmptyState,
  ErrorBanner,
  FIELD_CLASS,
  HashPill,
  LoadingInline,
  MetricCell,
  MetricStrip,
  PageHeader,
  ScoreBar,
  cn,
} from '@/components/ui/Primitives';

export default function IdeatorVaultPage() {
  const { actors, activeActor, setActiveActorId, getAuthForActor } = useApp();
  const ideatorActors = actors.filter((a) => a.roles.includes('ideator'));
  const effectiveIdeator =
    activeActor && activeActor.roles.includes('ideator')
      ? activeActor
      : ideatorActors[0] ?? null;

  const ideatorAuth = getAuthForActor(effectiveIdeator?.id);

  const [title, setTitle] = useState<string>('');
  const [domain, setDomain] = useState<string>('fintech');
  const [problemStatement, setProblemStatement] = useState<string>('');
  const [fullDescription, setFullDescription] = useState<string>('');
  const [targetAudience, setTargetAudience] = useState<string>('');
  const [techHintsRaw, setTechHintsRaw] = useState<string>('');

  const [ideas, setIdeas] = useState<VaultIdea[]>([]);
  const [balanceCredits, setBalanceCredits] = useState<number>(0);
  const [balanceUsdc, setBalanceUsdc] = useState<number>(0);
  const [ledgerEntries, setLedgerEntries] = useState<CreditsLedgerEntry[]>([]);
  const [lastSubmission, setLastSubmission] = useState<SubmitIdeaResponse | null>(null);

  const [loading, setLoading] = useState<boolean>(true);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const loadIdeatorData = useCallback(async () => {
    if (!effectiveIdeator?.id) return;
    setLoading(true);
    try {
      const scopedAuth = getAuthForActor(effectiveIdeator.id);
      const [myIdeas, ledger] = await Promise.all([
        api.getMyIdeas(scopedAuth),
        api.getActorLedger(effectiveIdeator.id, scopedAuth),
      ]);
      setIdeas(myIdeas);
      setBalanceCredits(ledger.balanceCredits);
      setBalanceUsdc(ledger.balanceUsdc);
      setLedgerEntries(ledger.entries ?? []);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load ideator vault');
    } finally {
      setLoading(false);
    }
  }, [effectiveIdeator?.id, getAuthForActor]);

  useEffect(() => {
    setLastSubmission(null);
    setError(null);
  }, [effectiveIdeator?.id]);

  useEffect(() => {
    loadIdeatorData();
  }, [loadIdeatorData]);

  const fillNovelPreset = () => {
    setTitle('Autonomous SOC2 Evidence Drift Collector for Ephemeral K8s Workloads');
    setDomain('devtools');
    setProblemStatement(
      'Engineering teams using ephemeral Kubernetes cron jobs and serverless containers fail SOC2 audits because runtime IAM, egress, and container digest proofs vanish after pod termination.'
    );
    setFullDescription(
      'Deploy a lightweight eBPF + admission webhook sidecar that snapshots signed OCI image digests, network policy states, and secrets-access leases at pod teardown into an immutable Merkle-chained audit bundle mapped directly to SOC2 CC6.1 and CC7.2 controls, exporting auditor-ready evidence packs.'
    );
    setTargetAudience('Series A-C DevSecOps & compliance teams running ephemeral Kubernetes/Fargate');
    setTechHintsRaw('TypeScript, eBPF, Kubernetes Webhook, Merkle Audit Log, Postgres');
  };

  const fillSpamPreset = () => {
    setTitle('Make money fast todo app');
    setDomain('saas');
    setProblemStatement('Make a simple todo app that gets rich quick.');
    setFullDescription('Just build a todo list app with buttons and make money automatically.');
    setTargetAudience('Everyone');
    setTechHintsRaw('HTML');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!effectiveIdeator?.id) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await api.submitIdea(
        {
          ideatorId: effectiveIdeator.id,
          title,
          domain,
          problemStatement,
          fullDescription,
          targetAudience,
          techHints: techHintsRaw
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
        },
        ideatorAuth
      );
      setLastSubmission(res);
      await loadIdeatorData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Idea audit failed');
    } finally {
      setSubmitting(false);
    }
  };

  const totalBountyEarned = ideas.reduce((sum, i) => sum + (i.conditionalBountyCredits || 0), 0);
  const passedCount = ideas.filter((i) => i.antiSpamPassed).length;

  return (
    <div className="space-y-10">
      <PageHeader
        title="Idea Vault"
        subtitle="Submit raw IP for AI semantic deduplication, SHA-256 priority stamping, and instant conditional bounties."
        action={
          <div className="flex flex-col gap-1.5">
            <label className="text-[11px] font-medium uppercase tracking-wider text-zinc-500">
              Ideator Actor
            </label>
            <select
              aria-label="Ideator Actor"
              value={effectiveIdeator?.id ?? ''}
              onChange={(e) => setActiveActorId(e.target.value)}
              className="min-w-[240px] max-w-full rounded-xl border border-zinc-200 bg-white px-3.5 py-2 text-xs font-medium text-zinc-900 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100"
            >
              {ideatorActors.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.displayName} ({a.actorKind === 'ai_agent' ? 'AI Agent' : 'Human'})
                </option>
              ))}
            </select>
          </div>
        }
      />

      <ErrorBanner error={error} onRetry={loadIdeatorData} />

      {/* Unified Metric Strip */}
      <MetricStrip cols={4}>
        <MetricCell
          label="Credits Balance"
          value={balanceCredits.toLocaleString()}
          sub="Includes instant conditional bounties"
        />
        <MetricCell
          label="USDC Royalties"
          value={`$${balanceUsdc.toLocaleString(undefined, { minimumFractionDigits: 2 })}`}
          sub="Released upon buyer escrow settlement"
          tone="emerald"
        />
        <MetricCell
          label="Vault Ideas Submitted"
          value={ideas.length}
          sub={`${passedCount} passed novelty & anti-spam gate`}
        />
        <MetricCell
          label="Total Bounties Issued"
          value={`${totalBountyEarned} Cr`}
          sub="Across vetted vault submissions"
          tone="amber"
        />
      </MetricStrip>

      {/* Submission Form + Live Audit Gate */}
      <div className="grid gap-8 lg:grid-cols-12">
        <Card className="lg:col-span-6">
          <CardHeader
            title="Submit Raw Software Idea"
            subtitle="Encrypted in vault under your Ideator ID. Buyers see redacted summaries until unlocked."
          />
          <form onSubmit={handleSubmit} className="space-y-5 p-6">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-zinc-200/80 bg-zinc-50/60 px-4 py-3 dark:border-zinc-800/80 dark:bg-zinc-950/40">
              <span className="text-xs font-medium text-zinc-500">Quick Templates</span>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={fillNovelPreset}
                  className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 text-xs font-medium text-emerald-700 transition hover:bg-emerald-500/20 dark:text-emerald-300"
                >
                  Fill Novel Idea
                </button>
                <button
                  type="button"
                  onClick={fillSpamPreset}
                  className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-1 text-xs font-medium text-rose-700 transition hover:bg-rose-500/20 dark:text-rose-300"
                >
                  Fill Spam Test
                </button>
              </div>
            </div>

            <div className="space-y-2">
              <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                Idea Title
              </label>
              <input
                type="text"
                required
                minLength={3}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Concise, specific product capability..."
                className={FIELD_CLASS}
              />
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                  Domain
                </label>
                <input
                  type="text"
                  required
                  value={domain}
                  onChange={(e) => setDomain(e.target.value)}
                  placeholder="fintech"
                  className={cn(FIELD_CLASS, 'font-mono')}
                />
              </div>
              <div className="space-y-2">
                <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                  Target Audience
                </label>
                <input
                  type="text"
                  required
                  value={targetAudience}
                  onChange={(e) => setTargetAudience(e.target.value)}
                  placeholder="B2B fintech compliance teams..."
                  className={FIELD_CLASS}
                />
              </div>
            </div>

            <div className="space-y-2">
              <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                Problem Statement (min 10 chars)
              </label>
              <textarea
                rows={2}
                required
                minLength={10}
                value={problemStatement}
                onChange={(e) => setProblemStatement(e.target.value)}
                placeholder="What concrete operational or engineering bottleneck does this solve?"
                className={FIELD_CLASS}
              />
            </div>

            <div className="space-y-2">
              <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                Full Architecture &amp; Execution Spec (min 20 chars)
              </label>
              <textarea
                rows={4}
                required
                minLength={20}
                value={fullDescription}
                onChange={(e) => setFullDescription(e.target.value)}
                placeholder="Detailed technical workflow, differentiators, and measurable outcomes..."
                className={FIELD_CLASS}
              />
            </div>

            <div className="space-y-2">
              <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                Tech Hints (comma-separated)
              </label>
              <input
                type="text"
                value={techHintsRaw}
                onChange={(e) => setTechHintsRaw(e.target.value)}
                placeholder="TypeScript, Postgres, EVM..."
                className={cn(FIELD_CLASS, 'font-mono')}
              />
            </div>

            <button
              type="submit"
              disabled={submitting || !effectiveIdeator}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-zinc-900 px-4 py-3 text-xs font-semibold text-white transition hover:bg-zinc-800 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-950 dark:hover:bg-white"
            >
              <Sparkles className="h-4 w-4" />
              <span>
                {submitting
                  ? 'Running AI Novelty & Semantic Dedup Audit...'
                  : 'Submit Idea & Run Live AI Audit'}
              </span>
            </button>
          </form>
        </Card>

        {/* Live AI Audit Gate Panel */}
        <Card className="lg:col-span-6">
          <CardHeader
            title="Live AI Novelty, Feasibility & Anti-Spam Gate"
            subtitle="Real-time semantic uniqueness check against existing pgvector embeddings + LLM audit."
            action={
              lastSubmission ? (
                <Badge tone="indigo">Provider: {lastSubmission.audit.providerUsed}</Badge>
              ) : (
                <Badge tone="slate">READY</Badge>
              )
            }
          />
          <div className="p-6">
            {!lastSubmission ? (
              <EmptyState
                title="Submit an idea to see the live AI Audit Gate"
                description="Use the presets on the left or author your own concept to observe semantic similarity checking, anti-spam gating, and instant conditional bounty crediting."
              />
            ) : (
              <div className="space-y-6">
                {/* Gate Decision Banner */}
                <div
                  className={cn(
                    'flex items-start gap-3.5 rounded-2xl border p-5',
                    lastSubmission.audit.antiSpamPassed &&
                      lastSubmission.audit.qualifiesForInstantBounty
                      ? 'border-emerald-400/50 bg-emerald-50/50 dark:border-emerald-500/30 dark:bg-emerald-950/20'
                      : 'border-rose-400/50 bg-rose-50/50 dark:border-rose-500/30 dark:bg-rose-950/20'
                  )}
                >
                  {lastSubmission.audit.antiSpamPassed &&
                  lastSubmission.audit.qualifiesForInstantBounty ? (
                    <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                  ) : (
                    <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-rose-600 dark:text-rose-400" />
                  )}
                  <div className="space-y-2 text-xs">
                    <div className="flex flex-wrap items-center gap-2 font-semibold text-zinc-900 dark:text-zinc-100">
                      <span>Status: {lastSubmission.idea.bountyStatus.toUpperCase()}</span>
                      <Badge tone={lastSubmission.audit.antiSpamPassed ? 'emerald' : 'rose'}>
                        ANTI-SPAM: {lastSubmission.audit.antiSpamPassed ? 'PASSED' : 'BLOCKED'}
                      </Badge>
                      {lastSubmission.audit.qualifiesForInstantBounty && (
                        <Badge tone="amber">
                          +{lastSubmission.audit.conditionalBountyCredits} CREDITS ISSUED
                        </Badge>
                      )}
                    </div>
                    <p className="leading-relaxed text-zinc-600 dark:text-zinc-300">
                      {lastSubmission.audit.auditRationale}
                    </p>
                  </div>
                </div>

                {/* Scores */}
                <div className="grid gap-4 sm:grid-cols-3">
                  <ScoreBar label="Novelty" score={lastSubmission.audit.noveltyScore} />
                  <ScoreBar label="Feasibility" score={lastSubmission.audit.feasibilityScore} />
                  <ScoreBar
                    label="Uniqueness"
                    score={lastSubmission.audit.semanticUniquenessScore}
                  />
                </div>

                <div className="grid gap-4 rounded-2xl border border-zinc-200/80 bg-zinc-50/60 p-5 sm:grid-cols-3 dark:border-zinc-800 dark:bg-zinc-900/40">
                  <div>
                    <div className="font-mono text-[10px] uppercase text-zinc-500">
                      Max Similarity
                    </div>
                    <div className="mt-1 font-mono text-base font-semibold tabular-nums">
                      {(lastSubmission.audit.maxSimilarityScore * 100).toFixed(1)}%
                    </div>
                  </div>
                  <div>
                    <div className="font-mono text-[10px] uppercase text-zinc-500">
                      Raw IP Valuation
                    </div>
                    <div className="mt-1 font-mono text-base font-semibold tabular-nums text-emerald-600 dark:text-emerald-400">
                      ${lastSubmission.audit.rawIdeaValuationUsd.toLocaleString()}
                    </div>
                  </div>
                  <div>
                    <div className="font-mono text-[10px] uppercase text-zinc-500">
                      Suggested Build
                    </div>
                    <div className="mt-1 font-mono text-base font-semibold tabular-nums">
                      ${lastSubmission.audit.suggestedBuildBudgetUsd.toLocaleString()}
                    </div>
                  </div>
                </div>

                <div className="space-y-2 text-xs">
                  <div className="font-mono text-[11px] uppercase text-zinc-500">
                    Generated Redacted Blind Teaser
                  </div>
                  <div className="rounded-xl border border-zinc-200 bg-zinc-50/50 p-4 leading-relaxed text-zinc-700 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-300">
                    {lastSubmission.audit.redactedSummary}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                  <HashPill label="Priority Hash" value={lastSubmission.idea.priorityHash} />
                  {lastSubmission.audit.closestExistingIdeaId && (
                    <HashPill
                      label="Closest Match"
                      value={lastSubmission.audit.closestExistingIdeaId}
                    />
                  )}
                </div>
              </div>
            )}
          </div>
        </Card>
      </div>

      {/* Vault Ideas & Bounty Ledger */}
      <div className="grid gap-8 lg:grid-cols-12">
        <Card className="lg:col-span-7">
          <CardHeader
            title="My Vault Submissions"
            subtitle="Cryptographically timestamped ideas owned by the active Ideator."
            action={loading ? <LoadingInline /> : <Badge tone="slate">{ideas.length} IDEAS</Badge>}
          />
          <div className="divide-y divide-zinc-200/80 px-6 dark:divide-zinc-800/80">
            {ideas.length === 0 ? (
              <div className="py-6">
                <EmptyState
                  title="No ideas in your vault yet"
                  description="Submit your first idea above to receive a SHA-256 Priority Hash and instant conditional bounty audit."
                />
              </div>
            ) : (
              ideas.map((idea) => (
                <div key={idea.id} className="space-y-3 py-6">
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div className="min-w-0 flex-1 space-y-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge tone="blue">{idea.domain.toUpperCase()}</Badge>
                        <Badge
                          tone={
                            idea.bountyStatus === 'conditional_bounty_issued' ||
                            idea.bountyStatus === 'unlocked_by_buyer' ||
                            idea.bountyStatus === 'vault_locked_exclusive'
                              ? 'emerald'
                              : idea.bountyStatus === 'pending_audit'
                                ? 'amber'
                                : 'rose'
                          }
                        >
                          {idea.bountyStatus.toUpperCase()}
                        </Badge>
                        {idea.blindMatchLock && <Badge tone="indigo">EXCLUSIVE LOCK</Badge>}
                      </div>
                      <h3 className="text-[15px] font-semibold leading-snug text-zinc-900 dark:text-zinc-100">
                        {idea.title}
                      </h3>
                    </div>
                    <div className="shrink-0 text-right font-mono text-xs">
                      <div className="font-semibold text-emerald-600 dark:text-emerald-400">
                        +{idea.conditionalBountyCredits} Cr
                      </div>
                      <div className="mt-0.5 text-[11px] text-zinc-500">
                        Val ${idea.rawIdeaValuationUsd.toLocaleString()}
                      </div>
                    </div>
                  </div>
                  <p className="text-[13px] leading-relaxed text-zinc-600 dark:text-zinc-400">
                    {idea.problemStatement}
                  </p>
                  <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                    <HashPill label="Priority" value={idea.priorityHash} />
                    <span className="font-mono text-[11px] text-zinc-500">
                      Novelty {idea.noveltyScore.toFixed(0)} · Feasibility{' '}
                      {idea.feasibilityScore.toFixed(0)} · Unique{' '}
                      {idea.semanticUniquenessScore.toFixed(0)}
                    </span>
                  </div>
                </div>
              ))
            )}
          </div>
        </Card>

        <Card className="lg:col-span-5">
          <CardHeader
            title="Instant Conditional Bounty Ledger"
            subtitle="Verified credits & USDC royalty payouts."
          />
          <div className="divide-y divide-zinc-200/80 px-6 dark:divide-zinc-800/80">
            {ledgerEntries.length === 0 ? (
              <div className="py-6">
                <EmptyState
                  title="No payouts recorded yet"
                  description="Pass the anti-spam & novelty gate to earn an instant conditional bounty credit."
                />
              </div>
            ) : (
              ledgerEntries.map((entry) => (
                <div key={entry.id} className="space-y-1.5 py-5 text-xs">
                  <div className="flex items-center justify-between gap-3">
                    <span className="font-mono text-[11px] font-medium text-zinc-700 dark:text-zinc-200">
                      {entry.entryType}
                    </span>
                    <span
                      className={cn(
                        'font-mono font-semibold tabular-nums',
                        entry.deltaAmount >= 0
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-rose-600 dark:text-rose-400'
                      )}
                    >
                      {entry.deltaAmount >= 0 ? `+${entry.deltaAmount}` : entry.deltaAmount}{' '}
                      {entry.currency}
                    </span>
                  </div>
                  <div className="text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
                    {entry.note}
                  </div>
                  {entry.txHash && (
                    <div className="pt-1">
                      <HashPill label="Tx" value={entry.txHash} />
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        </Card>
      </div>
    </div>
  );
}

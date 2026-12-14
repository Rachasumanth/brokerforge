'use client';

import React, { useCallback, useEffect, useState } from 'react';
import type {
  BlindIdeaTeaser,
  ComparisonBenchmark,
  CreditsLedgerEntry,
  DesiredAssetType,
  FungibleTask,
  Project,
  ProvenanceCertificate,
  TaskSubmission,
  VaultIdea,
} from '@brokerforge/shared';
import {
  BarChart3,
  Bot,
  CheckCircle2,
  Coins,
  Download,
  Droplets,
  FileCode2,
  FolderSearch,
  Lock,
  Play,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Unlock,
  User,
} from 'lucide-react';
import { useApp } from '@/components/AppContext';
import { ArtifactFilesViewer } from '@/components/ArtifactFilesViewer';
import {
  api,
  BuyerCatalogResponse,
  CommissionProjectResponse,
  DiscoverResponse,
  ProjectDetailResponse,
  SettleProjectResponse,
} from '@/lib/api';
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
  ScoreBar,
  cn,
} from '@/components/ui/Primitives';

const PROJECT_STAGES = [
  'scoping',
  'matched',
  'in_build',
  'jury_review',
  'ready_for_settlement',
  'settled',
] as const;

export default function BuyerDealRoomPage() {
  const { actors, activeActor, setActiveActorId, getAuthForActor, health } = useApp();
  const buyerActors = actors.filter((a) => a.roles.includes('buyer'));
  const effectiveBuyer =
    activeActor && activeActor.roles.includes('buyer')
      ? activeActor
      : buyerActors[0] ?? null;

  const buyerAuth = getAuthForActor(effectiveBuyer?.id);

  // Credits & Ledger
  const [balanceCredits, setBalanceCredits] = useState<number>(0);
  const [balanceUsdc, setBalanceUsdc] = useState<number>(0);
  const [ledgerEntries, setLedgerEntries] = useState<CreditsLedgerEntry[]>([]);
  const [topupBusy, setTopupBusy] = useState<boolean>(false);
  const [faucetBusy, setFaucetBusy] = useState<boolean>(false);
  const [faucetNotice, setFaucetNotice] = useState<string | null>(null);

  // Discovery & Blind Match
  const [goal, setGoal] = useState<string>(
    'Build a resilient B2B webhook replay & dead-letter inspection control plane with signed HMAC verification'
  );
  const [budgetUsd, setBudgetUsd] = useState<number>(2800);
  const [budgetDraft, setBudgetDraft] = useState<string>('2800');
  const [timelineDays, setTimelineDays] = useState<number>(10);
  const [timelineDraft, setTimelineDraft] = useState<string>('10');
  const [domain, setDomain] = useState<string>('devtools');
  const [desiredAsset, setDesiredAsset] = useState<DesiredAssetType>('polished_product');
  const [exclusiveLock, setExclusiveLock] = useState<boolean>(true);
  const [discoverLimit, setDiscoverLimit] = useState<number>(6);

  const [discovery, setDiscovery] = useState<DiscoverResponse | null>(null);
  const [discoverBusy, setDiscoverBusy] = useState<boolean>(false);
  const [unlockBusyId, setUnlockBusyId] = useState<string | null>(null);
  const [unlockedIdea, setUnlockedIdea] = useState<VaultIdea | null>(null);

  // Blind Vault Catalog Browser & Benchmark Comparison
  const [catalog, setCatalog] = useState<BuyerCatalogResponse | null>(null);
  const [catalogDomain, setCatalogDomain] = useState<string>('all');
  const [catalogSearch, setCatalogSearch] = useState<string>('');
  const [catalogOffset, setCatalogOffset] = useState<number>(0);
  const [catalogLoading, setCatalogLoading] = useState<boolean>(false);
  const [benchmark, setBenchmark] = useState<ComparisonBenchmark | null>(null);
  const [benchmarkBusy, setBenchmarkBusy] = useState<boolean>(false);
  const [cancelBusy, setCancelBusy] = useState<boolean>(false);
  const [exportBusy, setExportBusy] = useState<boolean>(false);

  // Projects & Live Pipeline
  const [projects, setProjects] = useState<Project[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState<string>('');
  const [projectDetail, setProjectDetail] = useState<ProjectDetailResponse | null>(null);
  const [commissionResult, setCommissionResult] = useState<CommissionProjectResponse | null>(null);
  const [settleResult, setSettleResult] = useState<SettleProjectResponse | null>(null);

  const [commissionBusy, setCommissionBusy] = useState<boolean>(false);
  const [settleBusy, setSettleBusy] = useState<boolean>(false);
  const [showLicenseModal, setShowLicenseModal] = useState<boolean>(false);

  const [loadingPage, setLoadingPage] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const loadCatalog = useCallback(async () => {
    if (!effectiveBuyer?.id) return;
    setCatalogLoading(true);
    try {
      const res = await api.getBuyerCatalog(
        {
          domain: catalogDomain === 'all' ? undefined : catalogDomain,
          q: catalogSearch.trim() || undefined,
          limit: 6,
          offset: catalogOffset,
        },
        getAuthForActor(effectiveBuyer.id)
      );
      setCatalog(res);
    } catch {
      // ignore background catalog error
    } finally {
      setCatalogLoading(false);
    }
  }, [effectiveBuyer?.id, catalogDomain, catalogSearch, catalogOffset, getAuthForActor]);

  useEffect(() => {
    loadCatalog();
  }, [loadCatalog]);

  const loadBuyerState = useCallback(async () => {
    if (!effectiveBuyer?.id) return;
    setLoadingPage(true);
    try {
      const scopedAuth = getAuthForActor(effectiveBuyer.id);
      const [creditsRes, projectsRes] = await Promise.all([
        api.getBuyerCredits(scopedAuth),
        api.listBuyerProjects(scopedAuth),
      ]);
      setBalanceCredits(creditsRes.balanceCredits);
      setBalanceUsdc(creditsRes.balanceUsdc);
      setLedgerEntries(creditsRes.entries ?? []);
      setProjects(projectsRes);
      setSelectedProjectId((prev) => {
        if (prev && projectsRes.some((p) => p.id === prev)) return prev;
        return projectsRes[0]?.id ?? '';
      });
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load buyer state');
    } finally {
      setLoadingPage(false);
    }
  }, [effectiveBuyer?.id, getAuthForActor]);

  const loadProjectDetail = useCallback(
    async (projectId: string) => {
      if (!projectId || !effectiveBuyer?.id) {
        setProjectDetail(null);
        setUnlockedIdea(null);
        return;
      }
      try {
        const detail = await api.getProjectDetail(projectId, getAuthForActor(effectiveBuyer.id));
        setProjectDetail(detail);
        setUnlockedIdea(detail.idea ?? null);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to load project details');
      }
    },
    [effectiveBuyer?.id, getAuthForActor]
  );

  useEffect(() => {
    setDiscovery(null);
    setUnlockedIdea(null);
    setProjectDetail(null);
    setCommissionResult(null);
    setSettleResult(null);
    setShowLicenseModal(false);
    setSelectedProjectId('');
    setFaucetNotice(null);
    setError(null);
  }, [effectiveBuyer?.id]);

  useEffect(() => {
    loadBuyerState();
  }, [loadBuyerState]);

  useEffect(() => {
    setCommissionResult(null);
    setSettleResult(null);
    setShowLicenseModal(false);
    const belongsToActiveBuyer =
      Boolean(selectedProjectId) &&
      projects.some((p) => p.id === selectedProjectId && p.buyerId === effectiveBuyer?.id);
    if (belongsToActiveBuyer) {
      loadProjectDetail(selectedProjectId);
    } else {
      setProjectDetail(null);
      setUnlockedIdea(null);
    }
  }, [selectedProjectId, projects, effectiveBuyer?.id, loadProjectDetail]);

  const handleTopup = async (usdcAmount: number, creditsAmount: number, planName: string) => {
    if (!effectiveBuyer?.id) return;
    setTopupBusy(true);
    setError(null);
    setFaucetNotice(null);
    try {
      const res = await api.topupBuyerCredits(
        { actorId: effectiveBuyer.id, usdcAmount, creditsAmount, planName },
        buyerAuth
      );
      setBalanceCredits(res.balanceCredits);
      setBalanceUsdc(res.balanceUsdc);
      const newEntries = res.usdcDebitEntry ? [res.entry, res.usdcDebitEntry] : [res.entry];
      setLedgerEntries((prev) => [...newEntries, ...prev]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Top-up failed');
    } finally {
      setTopupBusy(false);
    }
  };

  const handleClaimLocalFaucet = async () => {
    if (!effectiveBuyer?.id) return;
    setFaucetBusy(true);
    setError(null);
    setFaucetNotice(null);
    try {
      const res = await api.claimLocalUsdcFaucet(
        { actorId: effectiveBuyer.id, amountUsdc: 5000 },
        buyerAuth
      );
      setBalanceUsdc(res.balanceUsdc);
      setBalanceCredits(res.balanceCredits);
      setLedgerEntries((prev) => [res.entry, ...prev]);
      setFaucetNotice(
        `Claimed +5,000 MockUSDC from local Hardhat faucet (tx ${res.txHash.slice(0, 12)}…).`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Hardhat USDC faucet claim failed');
    } finally {
      setFaucetBusy(false);
    }
  };

  const handleDiscover = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!effectiveBuyer?.id) return;
    setDiscoverBusy(true);
    setError(null);
    try {
      const res = await api.discoverIdeas(
        {
          buyerId: effectiveBuyer.id,
          goal,
          budgetUsd,
          timelineDays,
          domain,
          desiredAsset,
          limit: discoverLimit,
        },
        buyerAuth
      );
      setDiscovery(res);
      await loadBuyerState();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Discovery failed');
    } finally {
      setDiscoverBusy(false);
    }
  };

  const handleUnlock = async (teaser: BlindIdeaTeaser) => {
    if (!effectiveBuyer?.id) return;
    setUnlockBusyId(teaser.ideaId);
    setError(null);
    try {
      const res = await api.unlockIdea(
        {
          buyerId: effectiveBuyer.id,
          ideaId: teaser.ideaId,
          exclusiveLock,
          desiredAsset,
          buyerGoal: goal,
          budgetUsd,
          timelineDays,
        },
        buyerAuth
      );
      setBalanceCredits(res.remainingCredits);
      if (res.project?.id) {
        setSelectedProjectId(res.project.id);
        await Promise.all([loadBuyerState(), loadProjectDetail(res.project.id)]);
      } else {
        await loadBuyerState();
      }
      setUnlockedIdea(res.idea);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unlock failed');
    } finally {
      setUnlockBusyId(null);
    }
  };

  const handleCommission = async (projectId: string) => {
    setCommissionBusy(true);
    setError(null);
    try {
      const res = await api.commissionProject(
        projectId,
        { budgetUsd, timelineDays, buyerGoal: goal },
        buyerAuth
      );
      setCommissionResult(res);
      await loadBuyerState();
      await loadProjectDetail(projectId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Commission decomposition failed');
    } finally {
      setCommissionBusy(false);
    }
  };

  const handleSettle = async (projectId: string) => {
    setSettleBusy(true);
    setError(null);
    try {
      const res = await api.settleProject(projectId, buyerAuth);
      setSettleResult(res);
      await loadBuyerState();
      await loadProjectDetail(projectId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Settlement failed');
    } finally {
      setSettleBusy(false);
    }
  };

  const handleRunBenchmark = async () => {
    setBenchmarkBusy(true);
    setError(null);
    try {
      const res = await api.compareBenchmark({
        budgetUsd: Math.max(100, budgetUsd),
        domain: domain || 'saas',
        productTier: budgetUsd >= 8000 ? 'enterprise' : budgetUsd >= 3500 ? 'growth' : 'mvp',
      });
      setBenchmark(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Benchmark failed');
    } finally {
      setBenchmarkBusy(false);
    }
  };

  const handleCancelProject = async (projectId: string) => {
    setCancelBusy(true);
    setError(null);
    try {
      const res = await api.cancelProject(projectId, buyerAuth);
      setFaucetNotice(
        res.refundedUsdc > 0
          ? `Project cancelled and $${res.refundedUsdc} USDC refunded to ledger.`
          : 'Project cancelled.'
      );
      await loadBuyerState();
      await loadProjectDetail(projectId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Cancel/refund failed');
    } finally {
      setCancelBusy(false);
    }
  };

  const handleDownloadDeliverables = async (projectId: string, format: 'json' | 'md') => {
    setExportBusy(true);
    setError(null);
    try {
      const { blob, filename } = await api.exportProjectBundle(projectId, format, buyerAuth);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Export deliverables failed');
    } finally {
      setExportBusy(false);
    }
  };

  const activeProject = projectDetail?.project ?? projects.find((p) => p.id === selectedProjectId) ?? null;
  const activeTasks: FungibleTask[] = projectDetail?.tasks ?? [];
  const activeSubmissions: TaskSubmission[] = projectDetail?.submissions ?? [];
  const activeProvenance: ProvenanceCertificate | null =
    projectDetail?.provenance ?? settleResult?.provenance ?? null;

  const nonCancelledTasks = activeTasks.filter((t) => t.status !== 'cancelled');
  const approvedTasksCount = nonCancelledTasks.filter((t) => t.status === 'approved').length;
  const totalNonCancelledTasks = nonCancelledTasks.length;
  const allNonCancelledApproved =
    totalNonCancelledTasks > 0 && nonCancelledTasks.every((t) => t.status === 'approved');
  const isPolishedProduct = activeProject?.desiredAsset === 'polished_product';
  const polishedReadyToSettle =
    !isPolishedProduct ||
    activeProject?.status === 'ready_for_settlement' ||
    activeProject?.status === 'settled' ||
    allNonCancelledApproved;
  const settleBlockedReason =
    !activeProject || !isPolishedProduct
      ? undefined
      : activeTasks.length === 0
        ? 'Click "Commission & Decompose Build" before settling a polished product'
        : !polishedReadyToSettle
          ? `${approvedTasksCount}/${totalNonCancelledTasks} packets approved by L1 Jury — complete Worker & Jury review before settling`
          : undefined;

  return (
    <div className="space-y-10">
      <PageHeader
        title="Buyer Deal Room"
        subtitle="Discover redacted vault ideas, commission clean-room builds, and settle on-chain provenance."
        action={
          <div className="flex flex-col gap-1.5">
            <label className="text-[11px] font-medium uppercase tracking-wider text-zinc-500">
              Buyer Actor
            </label>
            <select
              aria-label="Buyer Actor"
              value={effectiveBuyer?.id ?? ''}
              onChange={(e) => setActiveActorId(e.target.value)}
              className="min-w-[240px] max-w-full rounded-xl border border-zinc-200 bg-white px-3.5 py-2 text-xs font-medium text-zinc-900 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100"
            >
              {buyerActors.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.displayName} ({b.actorKind === 'ai_agent' ? 'AI Agent' : 'Human'})
                </option>
              ))}
            </select>
          </div>
        }
      />

      <ErrorBanner error={error} onRetry={loadBuyerState} />

      {/* Unified Swiss Bento Metric Strip + Separate Credit Top-Up Row */}
      <div className="space-y-5">
        <MetricStrip cols={3}>
          <MetricCell
            label="Broker Credits"
            value={balanceCredits.toLocaleString()}
            sub="Used for AI discovery & blind idea unlocks"
          />
          <MetricCell
            label="USDC Treasury"
            value={`$${balanceUsdc.toLocaleString(undefined, { minimumFractionDigits: 2 })}`}
            sub="Available for on-chain escrow locks"
            tone="emerald"
          />
          <MetricCell
            label="Buyer Projects"
            value={projects.length}
            sub={activeProject ? `Active: ${activeProject.status}` : 'No active commission'}
          />
        </MetricStrip>

        <Card className="space-y-3 px-6 py-4">
          <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
            <div className="space-y-0.5">
              <div className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                Subscription Credits Top-Up (1 USDC = 10 Credits)
              </div>
              <div className="text-xs text-zinc-500 dark:text-zinc-400">
                Convert USDC treasury into Broker Credits for semantic vault discovery &amp; priority locks
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2.5">
              {(topupBusy || faucetBusy) && (
                <LoadingInline label={faucetBusy ? 'Minting MockUSDC...' : 'Converting...'} />
              )}
              {health?.evm?.chainId === 31337 && (
                <button
                  type="button"
                  disabled={faucetBusy || topupBusy || !effectiveBuyer}
                  onClick={handleClaimLocalFaucet}
                  className="inline-flex items-center gap-2 rounded-xl border border-emerald-500/40 bg-emerald-50/80 px-3.5 py-2 font-mono text-xs font-semibold text-emerald-800 transition hover:bg-emerald-100 disabled:opacity-50 dark:border-emerald-500/30 dark:bg-emerald-950/40 dark:text-emerald-300 dark:hover:bg-emerald-900/40"
                >
                  <Droplets className="h-3.5 w-3.5" />
                  <span>Claim Local Hardhat Faucet (+5,000 MockUSDC)</span>
                </button>
              )}
              {[
                {
                  usdcAmount: 25,
                  creditsAmount: 250,
                  label: '25 USDC → 250 Cr',
                  plan: 'starter_pack',
                },
                {
                  usdcAmount: 100,
                  creditsAmount: 1000,
                  label: '100 USDC → 1,000 Cr',
                  plan: 'pro_subscription',
                },
                {
                  usdcAmount: 500,
                  creditsAmount: 5000,
                  label: '500 USDC → 5,000 Cr',
                  plan: 'enterprise_pool',
                },
              ].map((pkg) => (
                <button
                  key={pkg.plan}
                  type="button"
                  disabled={topupBusy || faucetBusy || !effectiveBuyer}
                  onClick={() => handleTopup(pkg.usdcAmount, pkg.creditsAmount, pkg.plan)}
                  className="inline-flex items-center gap-2 rounded-xl border border-zinc-200 bg-zinc-50 px-3.5 py-2 font-mono text-xs font-medium text-zinc-900 transition hover:border-zinc-300 hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100 dark:hover:border-zinc-700 dark:hover:bg-zinc-800"
                >
                  <span>{pkg.label}</span>
                </button>
              ))}
            </div>
          </div>

          {faucetNotice && (
            <div className="flex items-center gap-2 rounded-xl border border-emerald-400/40 bg-emerald-50/70 px-3.5 py-2 text-xs text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-950/30 dark:text-emerald-200">
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
              <span>{faucetNotice}</span>
            </div>
          )}
        </Card>
      </div>

      {/* Step 1 & 2: AI Broker Discovery & Blind Teaser Feed */}
      <div className="grid gap-8 lg:grid-cols-12">
        <Card className="lg:col-span-5">
          <CardHeader
            title="1. AI Broker Needs Discovery"
            subtitle="Match vaulted IP blindly without exposing unpurchased specifications."
          />
          <form onSubmit={handleDiscover} className="space-y-5 p-6">
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => {
                  setDomain('devtools');
                  setBudgetUsd(2800);
                  setBudgetDraft('2800');
                  setGoal(
                    'Need a resilient B2B webhook replay & dead-letter inspection plane with HMAC verification'
                  );
                }}
                className="rounded-lg border border-zinc-200 px-2.5 py-1 text-xs text-zinc-600 transition hover:bg-zinc-50 dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-900"
              >
                Preset: Webhook Replay
              </button>
              <button
                type="button"
                onClick={() => {
                  setDomain('fintech');
                  setBudgetUsd(4500);
                  setBudgetDraft('4500');
                  setGoal(
                    'Cross-jurisdiction crypto & SaaS tax compliance ledger with audit-ready journal exports'
                  );
                }}
                className="rounded-lg border border-zinc-200 px-2.5 py-1 text-xs text-zinc-600 transition hover:bg-zinc-50 dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-900"
              >
                Preset: Fintech Tax Ledger
              </button>
            </div>

            <div className="space-y-2">
              <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                Goal / Problem Statement
              </label>
              <textarea
                rows={3}
                value={goal}
                onChange={(e) => setGoal(e.target.value)}
                required
                className={FIELD_CLASS}
              />
            </div>

            <div className="grid gap-4 sm:grid-cols-3">
              <div className="space-y-2">
                <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                  Budget ($)
                </label>
                <input
                  type="number"
                  min={50}
                  value={budgetDraft}
                  onChange={(e) => {
                    const raw = e.target.value;
                    setBudgetDraft(raw);
                    const n = Number(raw);
                    if (raw !== '' && Number.isFinite(n) && n >= 50) {
                      setBudgetUsd(Math.round(n));
                    }
                  }}
                  onBlur={() => {
                    const n = Number(budgetDraft);
                    const clamped = Number.isFinite(n) ? Math.max(50, Math.round(n)) : 50;
                    setBudgetUsd(clamped);
                    setBudgetDraft(String(clamped));
                  }}
                  className={cn(FIELD_CLASS, 'font-mono')}
                />
              </div>
              <div className="space-y-2">
                <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                  Timeline (d)
                </label>
                <input
                  type="number"
                  min={1}
                  max={365}
                  value={timelineDraft}
                  onChange={(e) => {
                    const raw = e.target.value;
                    setTimelineDraft(raw);
                    const n = Number(raw);
                    if (raw !== '' && Number.isFinite(n) && n >= 1) {
                      setTimelineDays(Math.min(365, Math.round(n)));
                    }
                  }}
                  onBlur={() => {
                    const n = Number(timelineDraft);
                    const clamped = Number.isFinite(n)
                      ? Math.max(1, Math.min(365, Math.round(n)))
                      : 7;
                    setTimelineDays(clamped);
                    setTimelineDraft(String(clamped));
                  }}
                  className={cn(FIELD_CLASS, 'font-mono')}
                />
              </div>
              <div className="space-y-2">
                <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                  Domain
                </label>
                <input
                  type="text"
                  value={domain}
                  onChange={(e) => setDomain(e.target.value)}
                  className={cn(FIELD_CLASS, 'font-mono')}
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-xs">
                <span className="text-zinc-500">Match Count:</span>
                {[4, 6, 10].map((cnt) => (
                  <button
                    key={cnt}
                    type="button"
                    onClick={() => setDiscoverLimit(cnt)}
                    className={cn(
                      'rounded-lg px-2.5 py-1 font-mono text-[11px] transition',
                      discoverLimit === cnt
                        ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950'
                        : 'border border-zinc-200 text-zinc-600 dark:border-zinc-800 dark:text-zinc-400'
                    )}
                  >
                    {cnt}
                  </button>
                ))}
              </div>
              <button
                type="button"
                disabled={benchmarkBusy}
                onClick={handleRunBenchmark}
                className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-900"
              >
                <BarChart3 className="h-3.5 w-3.5" />
                <span>{benchmarkBusy ? 'Benchmarking...' : 'Compare vs Upwork & Cursor'}</span>
              </button>
            </div>

            <div className="space-y-2">
              <span className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                Desired Acquisition Asset
              </span>
              <div className="grid gap-3 sm:grid-cols-2">
                {(
                  [
                    {
                      id: 'polished_product',
                      title: 'Polished Product',
                      desc: 'Unlock + split into Dev/QA/GTM',
                    },
                    {
                      id: 'raw_idea',
                      title: 'Raw Idea IP',
                      desc: 'Exclusive lock + Hash deed',
                    },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setDesiredAsset(opt.id)}
                    className={cn(
                      'rounded-xl border p-3.5 text-left transition',
                      desiredAsset === opt.id
                        ? 'border-zinc-400 bg-zinc-100/70 dark:border-zinc-600 dark:bg-zinc-900'
                        : 'border-zinc-200 hover:border-zinc-300 dark:border-zinc-800 dark:hover:border-zinc-700'
                    )}
                  >
                    <div className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                      {opt.title}
                    </div>
                    <div className="mt-1 text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
                      {opt.desc}
                    </div>
                  </button>
                ))}
              </div>
            </div>

            <label className="flex items-start gap-2.5 text-xs leading-relaxed text-zinc-600 dark:text-zinc-300">
              <input
                type="checkbox"
                checked={exclusiveLock}
                onChange={(e) => setExclusiveLock(e.target.checked)}
                className="mt-0.5 rounded border-zinc-400 accent-zinc-800 dark:accent-zinc-200"
              />
              <span>Request Exclusive Vault Lock upon unlock (removes from open pool)</span>
            </label>

            <button
              type="submit"
              disabled={discoverBusy || !effectiveBuyer}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-zinc-900 px-4 py-3 text-xs font-semibold text-white transition hover:bg-zinc-800 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-950 dark:hover:bg-white"
            >
              <Sparkles className="h-4 w-4" />
              <span>{discoverBusy ? 'Querying Blind Vault...' : 'Run AI Broker Discovery'}</span>
            </button>
          </form>
        </Card>

        {/* Blind Teaser Results */}
        <Card className="lg:col-span-7">
          <CardHeader
            title="2. Blind Teaser Matches"
            subtitle="Full architecture and ideator identity stay redacted until unlocked with credits."
            action={
              discovery ? (
                <Badge tone="indigo">Provider: {discovery.providerUsed}</Badge>
              ) : (
                <Badge tone="slate">AWAITING QUERY</Badge>
              )
            }
          />
          <div className="space-y-5 p-6">
            {!discovery ? (
              <EmptyState
                title="No blind match scan run yet"
                description="Submit your needs on the left to invoke the Clean-Room AI Broker against semantic pgvector vault ideas."
              />
            ) : (
              <>
                <div className="rounded-xl border border-zinc-200/80 bg-zinc-50/70 p-4 text-[13px] leading-relaxed text-zinc-700 dark:border-zinc-800 dark:bg-zinc-900/50 dark:text-zinc-300">
                  <span className="font-semibold text-zinc-900 dark:text-zinc-100">
                    Broker Synthesis:{' '}
                  </span>
                  {discovery.discoverySummary}
                </div>

                {discovery.matches.length === 0 ? (
                  <EmptyState
                    title="No vault ideas matched your criteria"
                    description="Try broadening the domain or increasing budget."
                  />
                ) : (
                  <div className="space-y-5">
                    {discovery.matches.map((m) => (
                      <div
                        key={m.ideaId}
                        className="space-y-4 rounded-2xl border border-zinc-200/90 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-950/30"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div className="flex flex-wrap items-center gap-2">
                            <Badge tone="blue">{m.domain.toUpperCase()}</Badge>
                            <Badge tone="amber">
                              <Lock className="h-3 w-3" />
                              SPEC REDACTED
                            </Badge>
                            {m.blindMatchLock && <Badge tone="rose">LOCKED</Badge>}
                            <span className="font-mono text-[11px] text-zinc-500">
                              Priority {m.priorityHashPrefix}…
                            </span>
                          </div>
                          <div className="font-mono text-xs font-semibold text-emerald-600 dark:text-emerald-400">
                            Fit: {m.fitScore.toFixed(0)}%
                          </div>
                        </div>

                        <p className="text-[13px] leading-relaxed text-zinc-700 dark:text-zinc-200">
                          {m.redactedTeaser}
                        </p>

                        <div className="grid gap-4 sm:grid-cols-3">
                          <ScoreBar label="Novelty" score={m.noveltyScore} />
                          <ScoreBar label="Feasibility" score={m.feasibilityScore} />
                          <ScoreBar label="Uniqueness" score={m.semanticUniquenessScore} />
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-4 border-t border-zinc-200/80 pt-4 dark:border-zinc-800/80">
                          <div className="flex flex-wrap items-center gap-4 font-mono text-xs text-zinc-500 dark:text-zinc-400">
                            <span>Raw IP ${m.estimatedRawPriceUsd.toLocaleString()}</span>
                            <span>Build ~${m.estimatedBuildBudgetUsd.toLocaleString()}</span>
                          </div>
                          <button
                            type="button"
                            disabled={unlockBusyId === m.ideaId}
                            onClick={() => handleUnlock(m)}
                            className="inline-flex items-center gap-2 rounded-xl bg-zinc-900 px-4 py-2 text-xs font-semibold text-white transition hover:bg-zinc-800 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-950 dark:hover:bg-white"
                          >
                            <Unlock className="h-3.5 w-3.5" />
                            <span>
                              {unlockBusyId === m.ideaId
                                ? 'Unlocking...'
                                : `Unlock Idea (${m.unlockCostCredits} Cr)`}
                            </span>
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
        </Card>
      </div>

      {/* Step 2.5: Benchmark Comparison + Browseable Blind Vault Catalog */}
      {benchmark && (
        <Card>
          <CardHeader
            title="3-Way Delivery Benchmark (BrokerForge vs Upwork vs Cursor Solo)"
            subtitle={`Estimated at $${benchmark.budgetUsd.toLocaleString()} for ${benchmark.domain} (${benchmark.productTier.toUpperCase()}).`}
          />
          <div className="space-y-4 p-6">
            <p className="text-xs leading-relaxed text-zinc-600 dark:text-zinc-300">
              {benchmark.recommendationSummary}
            </p>
            <div className="grid gap-4 md:grid-cols-3">
              {[benchmark.brokerforge, benchmark.upwork, benchmark.cursorSolo].map((row) => (
                <div
                  key={row.platform}
                  className={cn(
                    'space-y-2 rounded-2xl border p-4 text-xs',
                    row.platform === 'brokerforge'
                      ? 'border-emerald-500/40 bg-emerald-50/30 dark:bg-emerald-950/15'
                      : 'border-zinc-200 dark:border-zinc-800'
                  )}
                >
                  <div className="flex items-center justify-between font-semibold">
                    <span>{row.label}</span>
                    <span className="font-mono text-emerald-600 dark:text-emerald-400">
                      ${row.estimatedTotalUsd.toLocaleString()}
                    </span>
                  </div>
                  <div className="font-mono text-[11px] text-zinc-500">
                    {row.estimatedTimelineDays}d · {row.buyerManagementHours}h mgmt · QA {row.independentQaScore}/100
                  </div>
                </div>
              ))}
            </div>
          </div>
        </Card>
      )}

      <Card>
        <CardHeader
          title="Browse Blind Vault Idea Directory"
          subtitle="Explore vetted domain categories before spending credits on semantic matching or full unlock."
          action={
            catalog ? (
              <Badge tone="slate">{catalog.totalCatalogCount} AVAILABLE IDEAS</Badge>
            ) : (
              <LoadingInline />
            )
          }
        />
        <div className="space-y-5 p-6">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setCatalogDomain('all');
                  setCatalogOffset(0);
                }}
                className={cn(
                  'rounded-xl px-3 py-1.5 text-xs font-medium transition',
                  catalogDomain === 'all'
                    ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950'
                    : 'border border-zinc-200 text-zinc-600 dark:border-zinc-800 dark:text-zinc-400'
                )}
              >
                All ({catalog?.totalCatalogCount ?? 0})
              </button>
              {(catalog?.domains ?? []).map((d) => (
                <button
                  key={d.domain}
                  type="button"
                  onClick={() => {
                    setCatalogDomain(d.domain);
                    setCatalogOffset(0);
                  }}
                  className={cn(
                    'rounded-xl px-3 py-1.5 font-mono text-[11px] transition',
                    catalogDomain === d.domain
                      ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950'
                      : 'border border-zinc-200 text-zinc-600 dark:border-zinc-800 dark:text-zinc-400'
                  )}
                >
                  {d.domain} ({d.count})
                </button>
              ))}
            </div>

            <div className="relative min-w-[220px]">
              <FolderSearch className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-zinc-400" />
              <input
                type="text"
                value={catalogSearch}
                onChange={(e) => {
                  setCatalogSearch(e.target.value);
                  setCatalogOffset(0);
                }}
                placeholder="Search blind teasers, tech..."
                className={cn(FIELD_CLASS, 'pl-8 text-xs')}
              />
            </div>
          </div>

          {catalogLoading && !catalog ? (
            <LoadingInline label="Loading blind catalog..." />
          ) : !catalog || catalog.teasers.length === 0 ? (
            <EmptyState
              title="No matching ideas in this filter"
              description="Clear search or select another domain category."
            />
          ) : (
            <>
              <div className="grid gap-4 md:grid-cols-2">
                {catalog.teasers.map((m) => (
                  <div
                    key={m.ideaId}
                    className="flex flex-col justify-between space-y-4 rounded-2xl border border-zinc-200/90 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-950/30"
                  >
                    <div className="space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <Badge tone="blue">{m.domain.toUpperCase()}</Badge>
                          <Badge tone="amber">
                            <Lock className="h-3 w-3" />
                            REDACTED
                          </Badge>
                        </div>
                        <span className="font-mono text-xs font-semibold text-emerald-600 dark:text-emerald-400">
                          Quality {m.fitScore.toFixed(0)}/100
                        </span>
                      </div>
                      <p className="text-[13px] leading-relaxed text-zinc-700 dark:text-zinc-200">
                        {m.redactedTeaser}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-zinc-200/80 pt-3 dark:border-zinc-800/80">
                      <span className="font-mono text-xs text-zinc-500">
                        Raw ${m.estimatedRawPriceUsd} · Build ~${m.estimatedBuildBudgetUsd}
                      </span>
                      <button
                        type="button"
                        disabled={unlockBusyId === m.ideaId}
                        onClick={() => handleUnlock(m)}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-zinc-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-zinc-800 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-950"
                      >
                        <Unlock className="h-3.5 w-3.5" />
                        <span>
                          {unlockBusyId === m.ideaId
                            ? 'Unlocking...'
                            : `Unlock (${m.unlockCostCredits} Cr)`}
                        </span>
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              <div className="flex items-center justify-between border-t border-zinc-200/80 pt-4 text-xs dark:border-zinc-800/80">
                <span className="font-mono text-zinc-500">
                  Showing {catalog.offset + 1}–
                  {Math.min(catalog.offset + catalog.teasers.length, catalog.totalCount)} of{' '}
                  {catalog.totalCount}
                </span>
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={catalogOffset === 0}
                    onClick={() => setCatalogOffset((o) => Math.max(0, o - 6))}
                    className="rounded-xl border border-zinc-200 px-3 py-1.5 disabled:opacity-40 dark:border-zinc-800"
                  >
                    Previous
                  </button>
                  <button
                    type="button"
                    disabled={catalog.offset + catalog.teasers.length >= catalog.totalCount}
                    onClick={() => setCatalogOffset((o) => o + 6)}
                    className="rounded-xl border border-zinc-200 px-3 py-1.5 disabled:opacity-40 dark:border-zinc-800"
                  >
                    Next
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      </Card>

      {/* Step 3: Live Build Pipeline Tracker & Crypto Checkout */}
      <Card>
        <CardHeader
          title="3. Live Build Pipeline Tracker & Crypto Checkout"
          subtitle="Inspect unlocked specs, decompose across clean-room roles, and settle USDC Escrow + ERC-721 Provenance."
          action={
            <div className="flex flex-wrap items-center gap-2.5">
              {loadingPage && <LoadingInline />}
              {selectedProjectId && (
                <button
                  type="button"
                  onClick={() => {
                    loadBuyerState();
                    loadProjectDetail(selectedProjectId);
                  }}
                  className="rounded-xl border border-zinc-200 bg-white px-3.5 py-2 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
                >
                  Refresh
                </button>
              )}
              <select
                aria-label="Select buyer project"
                value={selectedProjectId}
                onChange={(e) => setSelectedProjectId(e.target.value)}
                className="max-w-[280px] truncate rounded-xl border border-zinc-200 bg-white px-3.5 py-2 text-xs font-medium text-zinc-900 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100"
              >
                {projects.length === 0 ? (
                  <option value="">No buyer projects yet</option>
                ) : (
                  projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.title} ({p.status})
                    </option>
                  ))
                )}
              </select>
            </div>
          }
        />

        <div className="space-y-8 p-6">
          {!activeProject ? (
            <EmptyState
              title="No active commission or unlocked raw-idea deal selected"
              description="Unlock a Blind Teaser Match above to instantiate a project and choose between Exclusive Raw Idea Purchase or Full Polished Product Commission."
            />
          ) : (
            <>
              {/* Project Overview & Stage Stepper */}
              <div className="space-y-6 rounded-2xl border border-zinc-200/80 bg-zinc-50/50 p-6 dark:border-zinc-800/80 dark:bg-zinc-950/40">
                <div className="flex flex-col gap-5 lg:flex-row lg:items-start lg:justify-between">
                  <div className="min-w-0 flex-1 space-y-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone="indigo">{activeProject.desiredAsset.toUpperCase()}</Badge>
                      <Badge
                        tone={
                          activeProject.status === 'settled'
                            ? 'emerald'
                            : activeProject.status === 'jury_review'
                              ? 'amber'
                              : 'blue'
                        }
                      >
                        {activeProject.status.toUpperCase()}
                      </Badge>
                      <span className="font-mono text-xs text-zinc-500">
                        Escrow ${activeProject.escrowAmountUsdc.toLocaleString()} USDC
                      </span>
                      {activeProject.juryVerificationScore !== null && (
                        <Badge tone="emerald">
                          Jury Score {activeProject.juryVerificationScore.toFixed(1)}/100
                        </Badge>
                      )}
                      {isPolishedProduct &&
                        activeTasks.length > 0 &&
                        activeProject.status !== 'settled' && (
                          <Badge tone={polishedReadyToSettle ? 'emerald' : 'amber'}>
                            {polishedReadyToSettle
                              ? `${approvedTasksCount}/${totalNonCancelledTasks} packets approved by L1 Jury · Ready to settle`
                              : `${approvedTasksCount}/${totalNonCancelledTasks} packets approved by L1 Jury — complete Worker & Jury review before settling`}
                          </Badge>
                        )}
                    </div>
                    <h3 className="text-lg font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
                      {activeProject.title}
                    </h3>
                    <p className="max-w-2xl text-[13px] leading-relaxed text-zinc-600 dark:text-zinc-300">
                      {activeProject.buyerGoal}
                    </p>
                    {(activeProject.specsHash || activeProject.escrowTxHash) && (
                      <div className="flex flex-wrap gap-2.5 pt-1">
                        {activeProject.specsHash && (
                          <HashPill label="Specs" value={activeProject.specsHash} />
                        )}
                        {activeProject.escrowTxHash && (
                          <HashPill label="Escrow Tx" value={activeProject.escrowTxHash} />
                        )}
                      </div>
                    )}
                  </div>

                  <div className="flex shrink-0 flex-wrap items-center gap-3">
                    {activeProject.desiredAsset === 'polished_product' &&
                      activeTasks.length === 0 &&
                      activeProject.status !== 'settled' && (
                        <button
                          type="button"
                          disabled={commissionBusy}
                          onClick={() => handleCommission(activeProject.id)}
                          className="inline-flex items-center gap-2 rounded-xl bg-zinc-900 px-4 py-2.5 text-xs font-semibold text-white hover:bg-zinc-800 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-950 dark:hover:bg-white"
                        >
                          <Play className="h-3.5 w-3.5" />
                          <span>
                            {commissionBusy
                              ? 'Decomposing...'
                              : 'Commission & Decompose Build'}
                          </span>
                        </button>
                      )}

                    {activeProject.status !== 'settled' && activeProject.status !== 'refunded' && (
                      <button
                        type="button"
                        disabled={
                          settleBusy ||
                          (isPolishedProduct && !polishedReadyToSettle)
                        }
                        title={settleBlockedReason}
                        onClick={() => handleSettle(activeProject.id)}
                        className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        <Coins className="h-3.5 w-3.5" />
                        <span>
                          {settleBusy
                            ? 'Settling On-Chain...'
                            : activeProject.desiredAsset === 'raw_idea'
                              ? 'Settle Raw Idea & Mint Lock NFT'
                              : activeTasks.length === 0
                                ? 'Commission Build Before Settling'
                                : 'Settle Escrow & Mint Provenance NFT'}
                        </span>
                      </button>
                    )}

                    {activeProject.status !== 'settled' &&
                      activeProject.status !== 'refunded' &&
                      approvedTasksCount === 0 && (
                        <button
                          type="button"
                          disabled={cancelBusy}
                          onClick={() => handleCancelProject(activeProject.id)}
                          className="inline-flex items-center gap-2 rounded-xl border border-rose-500/40 bg-rose-50/70 px-3.5 py-2.5 text-xs font-semibold text-rose-700 hover:bg-rose-100 disabled:opacity-50 dark:bg-rose-950/30 dark:text-rose-300"
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                          <span>{cancelBusy ? 'Cancelling...' : 'Cancel & Refund'}</span>
                        </button>
                      )}

                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={exportBusy}
                        onClick={() => handleDownloadDeliverables(activeProject.id, 'md')}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-200 bg-white px-3 py-2 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200"
                      >
                        <Download className="h-3.5 w-3.5" />
                        <span>IP Pack (.md)</span>
                      </button>
                      <button
                        type="button"
                        disabled={exportBusy}
                        onClick={() => handleDownloadDeliverables(activeProject.id, 'json')}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-200 bg-white px-3 py-2 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200"
                      >
                        <Download className="h-3.5 w-3.5" />
                        <span>.json</span>
                      </button>
                    </div>
                  </div>
                </div>

                {/* Progress Stepper */}
                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
                  {PROJECT_STAGES.map((st, idx) => {
                    const currentIdx = PROJECT_STAGES.indexOf(
                      activeProject.status as (typeof PROJECT_STAGES)[number]
                    );
                    const done = currentIdx >= idx;
                    return (
                      <div
                        key={st}
                        className={cn(
                          'rounded-xl border px-3 py-2 text-center font-mono text-[10px] uppercase tracking-wide',
                          done
                            ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                            : 'border-zinc-200 bg-white text-zinc-400 dark:border-zinc-800 dark:bg-zinc-950'
                        )}
                      >
                        {st.replaceAll('_', ' ')}
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Unlocked Full Idea Spec */}
              {unlockedIdea && (
                <div className="space-y-3 rounded-2xl border border-zinc-200/80 bg-zinc-50/50 p-6 dark:border-zinc-800/80 dark:bg-zinc-950/30">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5">
                      <Unlock className="h-4 w-4 text-zinc-700 dark:text-zinc-300" />
                      <span className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                        Unlocked Vault Spec: {unlockedIdea.title}
                      </span>
                    </div>
                    <HashPill label="Priority Hash" value={unlockedIdea.priorityHash} />
                  </div>
                  <p className="text-[13px] leading-relaxed text-zinc-600 dark:text-zinc-300">
                    {unlockedIdea.fullDescription}
                  </p>
                  <div className="flex flex-wrap gap-2 pt-1">
                    {unlockedIdea.techHints.map((hint) => (
                      <Badge key={hint} tone="slate">
                        {hint}
                      </Badge>
                    ))}
                  </div>
                </div>
              )}

              {commissionResult && (
                <div className="rounded-xl border border-zinc-200 bg-zinc-50/70 p-4 text-xs leading-relaxed text-zinc-700 dark:border-zinc-800 dark:bg-zinc-900/50 dark:text-zinc-300">
                  <span className="font-semibold text-zinc-900 dark:text-zinc-100">
                    AI Broker Routing ({commissionResult.providerUsed}):{' '}
                  </span>
                  {commissionResult.routingNotes}
                </div>
              )}

              {/* Clean-Room Role Packets Grid */}
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h4 className="text-xs font-semibold uppercase tracking-wider text-zinc-500">
                    Clean-Room Execution Packets ({activeTasks.length})
                  </h4>
                  <span className="font-mono text-[11px] text-zinc-400">
                    Dev · QA · Analytics · Marketing
                  </span>
                </div>

                {activeTasks.length === 0 ? (
                  <EmptyState
                    title="No decomposed build packets yet"
                    description={
                      activeProject.desiredAsset === 'raw_idea'
                        ? 'This is a Raw Idea acquisition — click "Settle Raw Idea & Mint Lock NFT" to finalize exclusive priority title.'
                        : 'Click "Commission & Decompose Build" to split this project into clean-room Dev/QA/Analytics/Marketing packets.'
                    }
                  />
                ) : (
                  <div className="grid min-w-0 gap-6 md:grid-cols-2">
                    {activeTasks.map((task) => {
                      const sub = activeSubmissions.find((s) => s.taskId === task.id);
                      const isAi = task.executionMode === 'internal_ai_employee';
                      return (
                        <div
                          key={task.id}
                          className="min-w-0 space-y-4 rounded-2xl border border-zinc-200/90 bg-white p-6 dark:border-zinc-800/80 dark:bg-zinc-950/30"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <Badge tone="blue">{task.taskKind.toUpperCase()}</Badge>
                              <Badge tone={isAi ? 'indigo' : 'amber'}>
                                {isAi ? (
                                  <>
                                    <Bot className="h-3 w-3" />
                                    AI EMPLOYEE
                                  </>
                                ) : (
                                  <>
                                    <User className="h-3 w-3" />
                                    {task.requiredLevel} WORKER
                                  </>
                                )}
                              </Badge>
                              <Badge
                                tone={
                                  task.status === 'approved' || task.status === 'settled'
                                    ? 'emerald'
                                    : task.status === 'revision_requested'
                                      ? 'rose'
                                      : 'slate'
                                }
                              >
                                {task.status.toUpperCase()}
                              </Badge>
                            </div>
                            <span className="font-mono text-xs font-semibold text-emerald-600 dark:text-emerald-400">
                              ${task.bountyUsdc} USDC
                            </span>
                          </div>

                          <div className="space-y-1.5">
                            <div className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                              {task.title}
                            </div>
                            <p className="text-[13px] leading-relaxed text-zinc-600 dark:text-zinc-400">
                              {task.objective}
                            </p>
                          </div>

                          {sub && (
                            <DisclosurePanel label={`Deliverable Artifact (${sub.status})`}>
                              <div className="space-y-3 text-xs">
                                <p className="leading-relaxed text-zinc-600 dark:text-zinc-300">
                                  {sub.summary}
                                </p>
                                <HashPill label="Artifact Hash" value={sub.artifactHash} />
                                <ArtifactFilesViewer artifact={sub.deliverableArtifact} />
                              </div>
                            </DisclosurePanel>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Provenance NFT & License Receipt */}
              {activeProvenance && (
                <div className="space-y-5 rounded-2xl border border-emerald-400/50 bg-emerald-50/30 p-6 dark:border-emerald-500/30 dark:bg-emerald-950/15">
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div className="flex items-start gap-3">
                      <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                      <div className="space-y-1">
                        <div className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                          Cryptographic IP Provenance Receipt &amp; ERC-721 Deed
                        </div>
                        <div className="text-xs text-zinc-600 dark:text-zinc-400">
                          {activeProvenance.title} · License: {activeProvenance.licenseType}
                        </div>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2.5">
                      {activeProvenance.tokenId && (
                        <Badge tone="emerald">NFT TOKEN #{activeProvenance.tokenId}</Badge>
                      )}
                      <button
                        type="button"
                        onClick={() => setShowLicenseModal((v) => !v)}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-200 bg-white px-3.5 py-1.5 text-xs font-medium text-zinc-800 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
                      >
                        <FileCode2 className="h-3.5 w-3.5" />
                        <span>{showLicenseModal ? 'Hide IP License' : 'View IP License'}</span>
                      </button>
                    </div>
                  </div>

                  <div className="flex flex-wrap gap-2.5">
                    <HashPill label="Priority" value={activeProvenance.priorityHash} />
                    <HashPill label="Spec" value={activeProvenance.specHash} />
                    <HashPill label="License" value={activeProvenance.licenseTermsHash} />
                    {activeProvenance.txHash && (
                      <HashPill label="Mint Tx" value={activeProvenance.txHash} />
                    )}
                    {settleResult?.lockTxHash && (
                      <HashPill label="Escrow Lock" value={settleResult.lockTxHash} />
                    )}
                    {settleResult?.releaseTxHash && (
                      <HashPill label="Escrow Release" value={settleResult.releaseTxHash} />
                    )}
                    {activeProvenance.contractAddress && (
                      <HashPill label="Registry" value={activeProvenance.contractAddress} />
                    )}
                  </div>

                  {settleResult?.splits && settleResult.splits.length > 0 && (
                    <div className="space-y-3 rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950/60">
                      <div className="font-mono text-[11px] uppercase tracking-wider text-zinc-500">
                        Atomic Escrow Split Distribution ({settleResult.rail})
                      </div>
                      <div className="grid gap-3 sm:grid-cols-3">
                        {settleResult.splits.map((sp, i) => (
                          <div
                            key={i}
                            className="flex items-center justify-between rounded-xl border border-zinc-200/80 px-3.5 py-2.5 text-xs dark:border-zinc-800"
                          >
                            <span className="font-mono text-[11px] text-zinc-600 dark:text-zinc-300">
                              {sp.role}
                            </span>
                            <span className="font-mono font-semibold text-emerald-600 dark:text-emerald-400">
                              ${sp.amountUsdc.toFixed(2)}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {showLicenseModal && (
                    <div className="space-y-3 rounded-xl border border-zinc-200 bg-white p-5 text-xs dark:border-zinc-800 dark:bg-zinc-950">
                      <div className="flex items-center justify-between font-semibold text-zinc-900 dark:text-zinc-100">
                        <span>{activeProvenance.licenseType} — Legal &amp; Cryptographic Commitment</span>
                        <span className="font-mono text-[11px] text-zinc-500">
                          Chain {activeProvenance.chainId ?? 'Off-Chain'}
                        </span>
                      </div>
                      <p className="leading-relaxed text-zinc-600 dark:text-zinc-300">
                        {activeProvenance.licenseType === 'EXCLUSIVE_VAULT_LOCK'
                          ? 'Grants Buyer exclusive global priority lock over the raw idea specification anchored by priorityHash, removing it from public discovery and preventing duplicate resale.'
                          : 'Full Work-For-Hire Commercial IP Assignment transferring all copyright, source artifacts, QA harnesses, telemetry schemas, and launch assets to Buyer upon escrow release.'}
                      </p>
                      <JsonBlock
                        data={{
                          provenanceId: activeProvenance.id,
                          assetType: activeProvenance.assetType,
                          tokenId: activeProvenance.tokenId,
                          manifestUri: activeProvenance.manifestUri,
                          priorityHash: activeProvenance.priorityHash,
                          specHash: activeProvenance.specHash,
                          licenseTermsHash: activeProvenance.licenseTermsHash,
                          issuedAt: activeProvenance.issuedAt,
                        }}
                      />
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </Card>

      {/* Ledger History */}
      <Card>
        <CardHeader
          title="Buyer Credits & USDC Settlement Ledger"
          subtitle="Immutable append-only audit log of top-ups, idea unlocks, and escrow transfers."
        />
        <div className="overflow-x-auto p-6">
          {ledgerEntries.length === 0 ? (
            <div className="text-xs text-zinc-500">No ledger entries recorded yet.</div>
          ) : (
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-zinc-200 font-mono text-[11px] uppercase text-zinc-500 dark:border-zinc-800">
                  <th className="py-3 pr-4">Type</th>
                  <th className="py-3 pr-4">Currency</th>
                  <th className="py-3 pr-4">Delta</th>
                  <th className="py-3 pr-4">Balance After</th>
                  <th className="py-3 pr-4">Tx Hash</th>
                  <th className="py-3">Note</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-200/80 dark:divide-zinc-800/70">
                {ledgerEntries.slice(0, 10).map((entry) => (
                  <tr key={entry.id}>
                    <td className="py-3.5 pr-4 font-mono text-[11px]">{entry.entryType}</td>
                    <td className="py-3.5 pr-4">
                      <Badge tone={entry.currency === 'USDC' ? 'emerald' : 'blue'}>
                        {entry.currency}
                      </Badge>
                    </td>
                    <td
                      className={cn(
                        'py-3.5 pr-4 font-mono font-semibold tabular-nums',
                        entry.deltaAmount >= 0
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-rose-600 dark:text-rose-400'
                      )}
                    >
                      {entry.deltaAmount >= 0 ? `+${entry.deltaAmount}` : entry.deltaAmount}
                    </td>
                    <td className="py-3.5 pr-4 font-mono tabular-nums">{entry.balanceAfter}</td>
                    <td className="py-3.5 pr-4">
                      {entry.txHash ? <HashPill value={entry.txHash} /> : <span className="text-zinc-400">—</span>}
                    </td>
                    <td className="py-3.5 text-zinc-600 dark:text-zinc-300">{entry.note}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </Card>
    </div>
  );
}

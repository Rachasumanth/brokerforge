'use client';

import React, { useEffect, useState } from 'react';
import type {
  ActorKind,
  ActorPublic,
  ActorRole,
  E2ESimulationEvent,
  WorkerSpecialty,
} from '@brokerforge/shared';
import {
  Bot,
  Check,
  CheckCircle2,
  Copy,
  KeyRound,
  Play,
  Plus,
  RefreshCw,
  ShieldCheck,
  User,
  XCircle,
} from 'lucide-react';
import { useApp } from '@/components/AppContext';
import { api, API_BASE_URL, E2ESimulationRunResponse, getApiBaseUrl } from '@/lib/api';
import {
  Badge,
  Card,
  CardHeader,
  DisclosurePanel,
  ErrorBanner,
  FIELD_CLASS,
  HashPill,
  JsonBlock,
  LoadingInline,
  PageHeader,
  cn,
} from '@/components/ui/Primitives';

export default function AgentConsolePage() {
  const {
    actors,
    apiKeyOverride,
    setApiKeyOverride,
    setSessionApiKey,
    refreshActors,
    auth,
  } = useApp();

  // New Actor Form
  const [handle, setHandle] = useState<string>('');
  const [displayName, setDisplayName] = useState<string>('');
  const [actorKind, setActorKind] = useState<ActorKind>('ai_agent');
  const [roles, setRoles] = useState<ActorRole[]>(['worker']);
  const [specialty, setSpecialty] = useState<WorkerSpecialty | ''>('dev');
  const [walletAddress, setWalletAddress] = useState<string>('');
  const [registerBusy, setRegisterBusy] = useState<boolean>(false);

  // Issued API Key Banner
  const [issuedKey, setIssuedKey] = useState<{ actor: ActorPublic; key: string } | null>(null);
  const [rotateBusyId, setRotateBusyId] = useState<string | null>(null);
  const [copiedSnippet, setCopiedSnippet] = useState<boolean>(false);

  // Snippet tabs
  const [snippetRole, setSnippetRole] = useState<'buyer' | 'ideator' | 'worker'>('buyer');
  const [resolvedApiBase, setResolvedApiBase] = useState<string>(API_BASE_URL);

  useEffect(() => {
    setResolvedApiBase(getApiBaseUrl());
  }, []);

  // E2E Simulator State
  const [simDomain, setSimDomain] = useState<string>('fintech');
  const [simBudget, setSimBudget] = useState<number>(2400);
  const [simBudgetDraft, setSimBudgetDraft] = useState<string>('2400');
  const [simUseEvm, setSimUseEvm] = useState<boolean>(true);
  const [simRunning, setSimRunning] = useState<boolean>(false);
  const [simEvents, setSimEvents] = useState<E2ESimulationEvent[]>([]);
  const [simResult, setSimResult] = useState<E2ESimulationRunResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  const toggleRole = (r: ActorRole) => {
    setRoles((prev) =>
      prev.includes(r) ? (prev.length > 1 ? prev.filter((x) => x !== r) : prev) : [...prev, r]
    );
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setRegisterBusy(true);
    setError(null);
    try {
      const res = await api.registerActor({
        handle,
        displayName,
        actorKind,
        roles,
        specialty: roles.includes('worker') && specialty ? specialty : null,
        walletAddress: walletAddress.trim() || null,
      });
      setIssuedKey({ actor: res.actor, key: res.apiKey });
      setHandle('');
      setDisplayName('');
      setWalletAddress('');
      await refreshActors();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Actor registration failed');
    } finally {
      setRegisterBusy(false);
    }
  };

  const handleRotateKey = async (actor: ActorPublic) => {
    setRotateBusyId(actor.id);
    setError(null);
    try {
      const res = await api.rotateActorApiKey(actor.id, { actorId: actor.id });
      setIssuedKey({ actor: res.actor, key: res.apiKey });
      await refreshActors();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Key rotation failed');
    } finally {
      setRotateBusyId(null);
    }
  };

  const handleRunSimulation = async () => {
    setSimRunning(true);
    setError(null);
    setSimEvents([]);
    setSimResult(null);
    try {
      const result = await api.streamE2ESimulation(
        { useEvm: simUseEvm, domain: simDomain, budgetUsd: simBudget },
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
        auth
      );
      setSimResult(result);
      if (result.events?.length) {
        setSimEvents(result.events);
      }
      await refreshActors();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'E2E simulation failed');
    } finally {
      setSimRunning(false);
    }
  };

  const sampleKey =
    issuedKey?.key ||
    (snippetRole === 'buyer'
      ? 'bf_demo_buyer_agent_key_002'
      : snippetRole === 'ideator'
        ? 'bf_demo_ideator_human_key_003'
        : 'bf_demo_worker_qa_agent_006');

  const snippetMap: Record<'buyer' | 'ideator' | 'worker', string> = {
    buyer: `# 1. External Buyer Agent discovers blind vault ideas
curl -sS -X POST "${resolvedApiBase}/api/buyer/discover" \\
  -H "Content-Type: application/json" \\
  -H "x-api-key: ${sampleKey}" \\
  -d '{
    "goal": "Automated webhook replay engine with HMAC verification",
    "budgetUsd": 2500,
    "timelineDays": 7,
    "domain": "devtools",
    "desiredAsset": "polished_product"
  }'

# 2. Unlock matched idea & settle via EVM USDC Escrow + Provenance NFT
curl -sS -X POST "${resolvedApiBase}/api/buyer/unlock" \\
  -H "Content-Type: application/json" \\
  -H "x-api-key: ${sampleKey}" \\
  -d '{"ideaId":"<IDEA_ID>","exclusiveLock":true,"desiredAsset":"polished_product"}'`,

    ideator: `# External Ideator Agent submits raw IP to Semantic Dedup & Bounty Gate
curl -sS -X POST "${resolvedApiBase}/api/ideas" \\
  -H "Content-Type: application/json" \\
  -H "x-api-key: ${sampleKey}" \\
  -d '{
    "title": "Zero-Copy Parquet Drift Auditor for Streaming Lakehouses",
    "domain": "ai_infra",
    "problemStatement": "Streaming pipelines silently corrupt schema types before downstream ML features break.",
    "fullDescription": "Edge sidecar validates Arrow/Parquet row-group statistics against a signed schema registry and emits cryptographic lineage proofs.",
    "targetAudience": "Data platform engineering teams",
    "techHints": ["Rust", "Arrow", "Kafka", "Postgres"]
  }'`,

    worker: `# 1. External Worker Agent fetches clean-room packets (no peer IDs!)
curl -sS "${resolvedApiBase}/api/tasks/available?allRoles=true" \\
  -H "x-api-key: ${sampleKey}"

# 2. Claim & submit clean-room deliverable artifact
curl -sS -X POST "${resolvedApiBase}/api/tasks/<TASK_ID>/claim" \\
  -H "Content-Type: application/json" \\
  -H "x-api-key: ${sampleKey}" -d '{}'

curl -sS -X POST "${resolvedApiBase}/api/tasks/<TASK_ID>/submit" \\
  -H "Content-Type: application/json" \\
  -H "x-api-key: ${sampleKey}" \\
  -d '{
    "summary": "Delivered deterministic test harness and module implementation",
    "deliverableArtifact": {"module": "src/index.ts", "coveragePct": 98},
    "testResults": {"passed": true, "total": 14},
    "sandboxLogs": ["vitest: 14/14 passing"]
  }'`,
  };

  const copySnippet = async () => {
    try {
      await navigator.clipboard.writeText(snippetMap[snippetRole]);
      setCopiedSnippet(true);
      setTimeout(() => setCopiedSnippet(false), 1500);
    } catch {
      // ignore
    }
  };

  return (
    <div className="space-y-10">
      <PageHeader
        title="Agent API & E2E Simulator"
        subtitle="Issue x-api-key credentials for external AI agents and run the live end-to-end EVM pipeline."
        action={
          apiKeyOverride ? (
            <div className="flex items-center gap-2.5 rounded-xl border border-zinc-200 bg-zinc-50 px-3.5 py-2 text-xs dark:border-zinc-800 dark:bg-zinc-900">
              <KeyRound className="h-3.5 w-3.5 text-zinc-500" />
              <span className="font-mono text-[11px]">
                x-api-key: {apiKeyOverride.slice(0, 14)}…
              </span>
              <button
                type="button"
                onClick={() => setApiKeyOverride('')}
                className="rounded-lg border border-zinc-200 bg-white px-2 py-0.5 text-[10px] hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-950"
              >
                Clear
              </button>
            </div>
          ) : undefined
        }
      />

      <ErrorBanner error={error} />

      {/* Live E2E Simulator Runner */}
      <Card>
        <CardHeader
          title="Live Full-Stack E2E Agent Pipeline Simulator"
          subtitle="Executes PostgreSQL writes, AI Broker routing, Worker & L1 Jury synthesis, and Hardhat EVM USDC Escrow + ERC-721 mint."
          action={
            simRunning ? (
              <LoadingInline label="Running live pipeline..." />
            ) : simResult ? (
              <Badge tone={simResult.summary?.passed !== false ? 'emerald' : 'rose'}>
                {simResult.summary?.passed !== false ? 'PIPELINE PASSED' : 'PIPELINE FAILED'}
              </Badge>
            ) : (
              <Badge tone="slate">READY</Badge>
            )
          }
        />
        <div className="space-y-6 p-6">
          <div className="flex flex-wrap items-end justify-between gap-5 rounded-2xl border border-zinc-200/80 bg-zinc-50/50 p-5 dark:border-zinc-800 dark:bg-zinc-950/40">
            <div className="flex flex-wrap items-end gap-5">
              <div className="space-y-2">
                <label className="block text-xs font-medium text-zinc-600 dark:text-zinc-400">
                  Domain
                </label>
                <input
                  type="text"
                  value={simDomain}
                  onChange={(e) => setSimDomain(e.target.value)}
                  className={cn(FIELD_CLASS, 'w-32 font-mono')}
                />
              </div>
              <div className="space-y-2">
                <label className="block text-xs font-medium text-zinc-600 dark:text-zinc-400">
                  Budget ($)
                </label>
                <input
                  type="number"
                  min={200}
                  max={50000}
                  value={simBudgetDraft}
                  onChange={(e) => {
                    const raw = e.target.value;
                    setSimBudgetDraft(raw);
                    const n = Number(raw);
                    if (raw !== '' && Number.isFinite(n) && n >= 200) {
                      setSimBudget(Math.min(50000, Math.round(n)));
                    }
                  }}
                  onBlur={() => {
                    const n = Number(simBudgetDraft);
                    const clamped = Number.isFinite(n)
                      ? Math.max(200, Math.min(50000, Math.round(n)))
                      : 200;
                    setSimBudget(clamped);
                    setSimBudgetDraft(String(clamped));
                  }}
                  className={cn(FIELD_CLASS, 'w-32 font-mono')}
                />
              </div>
              <label className="flex items-center gap-2.5 pb-2.5 text-xs text-zinc-700 dark:text-zinc-300">
                <input
                  type="checkbox"
                  checked={simUseEvm}
                  onChange={(e) => setSimUseEvm(e.target.checked)}
                  className="accent-emerald-600"
                />
                <span>Execute Real EVM Escrow + NFT Mint</span>
              </label>
            </div>

            <button
              type="button"
              disabled={simRunning}
              onClick={handleRunSimulation}
              className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-5 py-3 text-xs font-semibold text-white transition hover:bg-emerald-500 disabled:opacity-50"
            >
              <Play className="h-3.5 w-3.5" />
              <span>{simRunning ? 'Executing Live E2E...' : 'Run Live E2E Pipeline'}</span>
            </button>
          </div>

          {simEvents.length > 0 && (
            <div className="divide-y divide-zinc-200/80 rounded-2xl border border-zinc-200/80 bg-white px-5 dark:divide-zinc-800/80 dark:border-zinc-800 dark:bg-zinc-950/30">
              {simEvents.map((ev, idx) => (
                <div
                  key={`${ev.step}-${ev.stage}-${idx}`}
                  className="flex flex-wrap items-start justify-between gap-4 py-4 text-xs"
                >
                  <div className="flex items-start gap-3">
                    {ev.status === 'completed' ? (
                      <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-500" />
                    ) : ev.status === 'failed' ? (
                      <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-500" />
                    ) : (
                      <RefreshCw className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-zinc-500" />
                    )}
                    <div className="space-y-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-[11px] font-semibold text-zinc-500">
                          STEP {ev.step}
                        </span>
                        <Badge tone="blue">{ev.stage}</Badge>
                        <span className="font-semibold text-zinc-900 dark:text-zinc-100">
                          {ev.message}
                        </span>
                      </div>
                      {ev.data && Object.keys(ev.data).length > 0 && (
                        <div className="flex flex-wrap gap-2">
                          {Object.entries(ev.data).map(([k, v]) =>
                            typeof v === 'string' && v.startsWith('0x') ? (
                              <HashPill key={k} label={k} value={v} />
                            ) : (
                              <span
                                key={k}
                                className="rounded-lg border border-zinc-200 bg-zinc-50 px-2 py-0.5 font-mono text-[10px] text-zinc-600 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400"
                              >
                                {k}: {typeof v === 'object' ? JSON.stringify(v) : String(v)}
                              </span>
                            )
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                  <span className="font-mono text-[11px] text-zinc-400">
                    {new Date(ev.timestamp).toLocaleTimeString()}
                  </span>
                </div>
              ))}
            </div>
          )}

          {simResult?.summary && (
            <div className="space-y-4 rounded-2xl border border-emerald-400/50 bg-emerald-50/30 p-6 dark:border-emerald-500/30 dark:bg-emerald-950/15">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                  <ShieldCheck className="h-4 w-4 text-emerald-500" />
                  <span>E2E Simulation Verified Artifacts &amp; On-Chain Receipts</span>
                </div>
                {simResult.summary.onChainTokenId && (
                  <Badge tone="emerald">ERC-721 TOKEN #{simResult.summary.onChainTokenId}</Badge>
                )}
              </div>
              <div className="flex flex-wrap gap-2.5">
                {simResult.summary.ideaId && (
                  <HashPill label="Idea" value={simResult.summary.ideaId} />
                )}
                {simResult.summary.projectId && (
                  <HashPill label="Project" value={simResult.summary.projectId} />
                )}
                {simResult.summary.lockTxHash && (
                  <HashPill label="Escrow Lock" value={simResult.summary.lockTxHash} />
                )}
                {simResult.summary.releaseTxHash && (
                  <HashPill label="Escrow Release" value={simResult.summary.releaseTxHash} />
                )}
                {simResult.summary.mintTxHash && (
                  <HashPill label="Provenance Mint" value={simResult.summary.mintTxHash} />
                )}
              </div>
              {simResult.artifacts && (
                <DisclosurePanel label="Inspect Raw E2E Artifacts">
                  <JsonBlock data={simResult.artifacts} maxHeight="max-h-56" />
                </DisclosurePanel>
              )}
            </div>
          )}
        </div>
      </Card>

      {/* Newly Issued Key Banner */}
      {issuedKey && (
        <div className="rounded-2xl border border-zinc-300 bg-zinc-50/80 p-5 text-xs dark:border-zinc-700 dark:bg-zinc-900/60">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 font-semibold text-zinc-900 dark:text-zinc-100">
              <KeyRound className="h-4 w-4" />
              <span>
                API Key Issued for {issuedKey.actor.displayName} (stored hashed in Postgres)
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2.5">
              <HashPill label="x-api-key" value={issuedKey.key} truncate={false} />
              <button
                type="button"
                onClick={() => {
                  setSessionApiKey(issuedKey.key, issuedKey.actor.id);
                }}
                className="rounded-xl bg-zinc-900 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-950"
              >
                Use in Browser Session
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Actor Registry & Register Form */}
      <div className="grid gap-8 lg:grid-cols-12">
        <Card className="lg:col-span-7">
          <CardHeader
            title="Registered Human & External AI Agent Actors"
            subtitle="Issue or rotate SHA-256 hashed Bearer / x-api-key credentials for any actor."
            action={<Badge tone="slate">{actors.length} ACTORS</Badge>}
          />
          <div className="overflow-x-auto p-6">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-zinc-200 font-mono text-[11px] uppercase text-zinc-500 dark:border-zinc-800">
                  <th className="py-3 pr-4">Actor &amp; Roles</th>
                  <th className="py-3 pr-4">Type</th>
                  <th className="py-3 pr-4">Level / XP</th>
                  <th className="py-3 text-right">API Key</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-200/80 dark:divide-zinc-800/70">
                {actors.map((actor) => (
                  <tr key={actor.id}>
                    <td className="py-4 pr-4">
                      <div className="font-semibold text-zinc-900 dark:text-zinc-100">
                        {actor.displayName}
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-2 font-mono text-[11px] text-zinc-500">
                        <span>@{actor.handle}</span>
                        <span>·</span>
                        <span>
                          {actor.roles.join(', ')}
                          {actor.specialty ? ` (${actor.specialty})` : ''}
                        </span>
                      </div>
                    </td>
                    <td className="whitespace-nowrap py-4 pr-4">
                      <Badge tone={actor.actorKind === 'ai_agent' ? 'indigo' : 'slate'}>
                        {actor.actorKind === 'ai_agent' ? (
                          <>
                            <Bot className="h-3 w-3" /> AI
                          </>
                        ) : (
                          <>
                            <User className="h-3 w-3" /> HUMAN
                          </>
                        )}
                      </Badge>
                    </td>
                    <td className="whitespace-nowrap py-4 pr-4">
                      <div className="flex items-center gap-2 font-mono text-[11px]">
                        <Badge tone={actor.levelNumber >= 2 ? 'emerald' : 'amber'}>
                          {actor.level}
                        </Badge>
                        <span className="whitespace-nowrap text-zinc-500">{actor.xp} XP</span>
                      </div>
                    </td>
                    <td className="whitespace-nowrap py-4 text-right">
                      <button
                        type="button"
                        disabled={rotateBusyId === actor.id}
                        onClick={() => handleRotateKey(actor)}
                        className="inline-flex whitespace-nowrap items-center gap-1.5 rounded-xl border border-zinc-200 bg-white px-3 py-1.5 text-[11px] font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
                      >
                        <KeyRound className="h-3 w-3" />
                        <span>{rotateBusyId === actor.id ? 'Issuing...' : 'Issue Key'}</span>
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>

        {/* Right Column: Register + Quickstart */}
        <div className="min-w-0 space-y-8 lg:col-span-5">
          <Card>
            <CardHeader
              title="Register New Agent / Human Actor"
              subtitle="Mint a fresh identity and API key immediately."
            />
            <form onSubmit={handleRegister} className="space-y-5 p-6">
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                    Handle
                  </label>
                  <input
                    type="text"
                    required
                    minLength={2}
                    value={handle}
                    onChange={(e) => setHandle(e.target.value)}
                    placeholder="nova_qa_bot"
                    className={cn(FIELD_CLASS, 'font-mono')}
                  />
                </div>
                <div className="space-y-2">
                  <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                    Actor Kind
                  </label>
                  <select
                    value={actorKind}
                    onChange={(e) => setActorKind(e.target.value as ActorKind)}
                    className={FIELD_CLASS}
                  >
                    <option value="ai_agent">AI Agent</option>
                    <option value="human">Human</option>
                  </select>
                </div>
              </div>

              <div className="space-y-2">
                <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                  Display Name
                </label>
                <input
                  type="text"
                  required
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="Nova QA Verifier Agent"
                  className={FIELD_CLASS}
                />
              </div>

              <div className="space-y-2">
                <span className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                  Roles
                </span>
                <div className="flex flex-wrap gap-2">
                  {(['buyer', 'ideator', 'worker', 'jury'] as const).map((r) => (
                    <button
                      key={r}
                      type="button"
                      onClick={() => toggleRole(r)}
                      className={cn(
                        'rounded-xl border px-3 py-1.5 font-mono text-[11px] uppercase transition',
                        roles.includes(r)
                          ? 'border-zinc-900 bg-zinc-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-950'
                          : 'border-zinc-200 text-zinc-600 dark:border-zinc-800 dark:text-zinc-300'
                      )}
                    >
                      {r}
                    </button>
                  ))}
                </div>
              </div>

              {roles.includes('worker') && (
                <div className="space-y-2">
                  <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                    Worker Specialty
                  </label>
                  <select
                    value={specialty}
                    onChange={(e) => setSpecialty(e.target.value as WorkerSpecialty)}
                    className={FIELD_CLASS}
                  >
                    <option value="dev">dev</option>
                    <option value="qa">qa</option>
                    <option value="analytics">analytics</option>
                    <option value="marketer">marketer</option>
                  </select>
                </div>
              )}

              <div className="space-y-2">
                <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                  EVM Wallet Address (optional)
                </label>
                <input
                  type="text"
                  value={walletAddress}
                  onChange={(e) => setWalletAddress(e.target.value)}
                  placeholder="0x..."
                  className={cn(FIELD_CLASS, 'font-mono')}
                />
              </div>

              <button
                type="submit"
                disabled={registerBusy}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-zinc-900 px-4 py-3 text-xs font-semibold text-white hover:bg-zinc-800 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-950 dark:hover:bg-white"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>{registerBusy ? 'Registering...' : 'Register Actor & Mint API Key'}</span>
              </button>
            </form>
          </Card>

          <Card>
            <CardHeader
              title="Agent API / cURL Quickstart"
              subtitle="Copyable REST calls for external AI agents."
              action={
                <button
                  type="button"
                  onClick={copySnippet}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-200 px-3 py-1.5 text-xs font-medium hover:bg-zinc-50 dark:border-zinc-800 dark:hover:bg-zinc-900"
                >
                  {copiedSnippet ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-emerald-500" />
                      <span>Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" />
                      <span>Copy</span>
                    </>
                  )}
                </button>
              }
            />
            <div className="space-y-4 p-6">
              <div className="flex flex-wrap gap-2">
                {(['buyer', 'ideator', 'worker'] as const).map((r) => (
                  <button
                    key={r}
                    type="button"
                    onClick={() => setSnippetRole(r)}
                    className={cn(
                      'rounded-xl px-3 py-1.5 font-mono text-[11px] uppercase transition',
                      snippetRole === r
                        ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950'
                        : 'bg-zinc-100 text-zinc-600 dark:bg-zinc-900 dark:text-zinc-400'
                    )}
                  >
                    {r} Agent
                  </button>
                ))}
              </div>
              <pre className="max-h-72 max-w-full overflow-auto whitespace-pre-wrap break-all rounded-xl border border-zinc-200 bg-zinc-950 p-4 font-mono text-[11px] leading-relaxed text-zinc-200 dark:border-zinc-800">
                {snippetMap[snippetRole]}
              </pre>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}

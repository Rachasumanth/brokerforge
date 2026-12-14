'use client';

import React, { useEffect, useState } from 'react';
import type {
  ActorKind,
  ActorPublic,
  ActorRole,
  WorkerSpecialty,
} from '@brokerforge/shared';
import {
  Activity,
  Bot,
  Check,
  CheckCircle2,
  Copy,
  KeyRound,
  Plus,
  ShieldCheck,
  User,
} from 'lucide-react';
import { useApp } from '@/components/AppContext';
import { api, API_BASE_URL, getApiBaseUrl } from '@/lib/api';
import {
  Badge,
  Card,
  CardHeader,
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

  // Live Auth & Health Check State
  const [diagBusy, setDiagBusy] = useState<boolean>(false);
  const [diagResult, setDiagResult] = useState<{
    authMe: Awaited<ReturnType<typeof api.getAuthMe>>;
    health: Awaited<ReturnType<typeof api.getHealth>>;
  } | null>(null);
  const [loginInput, setLoginInput] = useState<string>('');
  const [loginBusy, setLoginBusy] = useState<boolean>(false);
  const [loginSuccess, setLoginSuccess] = useState<string | null>(null);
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

  const handleVerifyAuthSession = async () => {
    setDiagBusy(true);
    setError(null);
    try {
      const [authMe, health] = await Promise.all([api.getAuthMe(auth), api.getHealth()]);
      setDiagResult({ authMe, health });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Auth / health probe failed');
    } finally {
      setDiagBusy(false);
    }
  };

  const handleLoginWithKeyOrHandle = async (e: React.FormEvent) => {
    e.preventDefault();
    const val = loginInput.trim();
    if (!val) return;
    setLoginBusy(true);
    setError(null);
    setLoginSuccess(null);
    try {
      const isKey = val.startsWith('bf_');
      const res = await api.loginActor(isKey ? { apiKey: val } : { handle: val.replace(/^@/, '') });
      if (isKey) {
        setSessionApiKey(val, res.actor.id);
      } else {
        setApiKeyOverride('');
        await refreshActors();
      }
      setLoginSuccess(`Authenticated as ${res.actor.displayName} (@${res.actor.handle})`);
      setLoginInput('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Login failed');
    } finally {
      setLoginBusy(false);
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
        title="Agent API & Actor Registry"
        subtitle="Issue x-api-key credentials for external AI agents, inspect live OpenRouter/EVM/Postgres health, and test session auth."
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

      {/* Live Auth & Infrastructure Probe */}
      <Card>
        <CardHeader
          title="Live API Authentication & Infrastructure Check"
          subtitle="Verify your active x-api-key / session credentials against /api/auth/me and inspect live PostgreSQL, OpenRouter, and EVM health."
          action={
            diagBusy ? (
              <LoadingInline label="Verifying..." />
            ) : diagResult ? (
              <Badge tone="emerald">VERIFIED · {diagResult.authMe.authMethod.toUpperCase()}</Badge>
            ) : (
              <Badge tone="slate">READY</Badge>
            )
          }
        />
        <div className="space-y-5 p-6">
          <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-zinc-200/80 bg-zinc-50/50 p-5 dark:border-zinc-800 dark:bg-zinc-950/40">
            <div className="space-y-1 text-xs">
              <div className="font-semibold text-zinc-900 dark:text-zinc-100">
                Active Credentials: {apiKeyOverride ? `x-api-key (${apiKeyOverride.slice(0, 14)}…)` : `x-actor-id (${auth.actorId?.slice(0, 8) ?? 'none'})`}
              </div>
              <div className="text-zinc-500 dark:text-zinc-400">
                Endpoint: <span className="font-mono">{resolvedApiBase}/api/auth/me</span> &amp;{' '}
                <span className="font-mono">/health</span>
              </div>
            </div>
            <button
              type="button"
              disabled={diagBusy}
              onClick={handleVerifyAuthSession}
              className="inline-flex items-center gap-2 rounded-xl bg-zinc-900 px-5 py-3 text-xs font-semibold text-white transition hover:bg-zinc-800 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-950 dark:hover:bg-white"
            >
              <Activity className="h-3.5 w-3.5" />
              <span>{diagBusy ? 'Probing API...' : 'Verify Live API Session'}</span>
            </button>
          </div>

          {diagResult && (
            <div className="grid gap-6 lg:grid-cols-2">
              <div className="space-y-2 rounded-2xl border border-emerald-400/40 bg-emerald-50/20 p-5 dark:border-emerald-500/30 dark:bg-emerald-950/10">
                <div className="flex items-center gap-2 text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                  <CheckCircle2 className="h-4 w-4 text-emerald-500" />
                  <span>Authenticated Actor (/api/auth/me)</span>
                </div>
                <JsonBlock data={diagResult.authMe} maxHeight="max-h-56" />
              </div>
              <div className="space-y-2 rounded-2xl border border-zinc-200/90 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-950/30">
                <div className="flex items-center gap-2 text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                  <ShieldCheck className="h-4 w-4 text-emerald-500" />
                  <span>Live Backend Health (/health)</span>
                </div>
                <JsonBlock data={diagResult.health} maxHeight="max-h-56" />
              </div>
            </div>
          )}

          <form
            onSubmit={handleLoginWithKeyOrHandle}
            className="flex flex-col gap-3 rounded-2xl border border-zinc-200/80 bg-zinc-50/50 p-4 sm:flex-row sm:items-center dark:border-zinc-800 dark:bg-zinc-950/40"
          >
            <input
              type="text"
              value={loginInput}
              onChange={(e) => setLoginInput(e.target.value)}
              placeholder="Authenticate with existing x-api-key (bf_...) or actor @handle"
              className={cn(FIELD_CLASS, 'flex-1 font-mono text-xs')}
            />
            <button
              type="submit"
              disabled={loginBusy || !loginInput.trim()}
              className="rounded-xl border border-zinc-200 bg-white px-4 py-2 text-xs font-semibold text-zinc-800 hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
            >
              {loginBusy ? 'Signing In...' : 'Authenticate Session'}
            </button>
          </form>
          {loginSuccess && (
            <div className="text-xs font-medium text-emerald-600 dark:text-emerald-400">
              {loginSuccess}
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

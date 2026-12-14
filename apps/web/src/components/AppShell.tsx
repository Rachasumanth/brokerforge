'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  Bot,
  Briefcase,
  Cpu,
  Lightbulb,
  MessageSquare,
  Moon,
  Scale,
  Sun,
  Terminal,
  User,
} from 'lucide-react';
import { useApp } from './AppContext';
import { api, API_BASE_URL, BrokerSummaryResponse, getApiBaseUrl } from '@/lib/api';
import { cn } from './ui/Primitives';

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const {
    actors,
    activeActor,
    setActiveActorId,
    apiKeyOverride,
    health,
    healthError,
    theme,
    setTheme,
    getAuthForActor,
  } = useApp();

  const [summary, setSummary] = useState<BrokerSummaryResponse | null>(null);
  const [displayApiUrl, setDisplayApiUrl] = useState<string>(API_BASE_URL);
  const [hoveredNav, setHoveredNav] = useState<string | null>(null);
  const [statusOpen, setStatusOpen] = useState<boolean>(false);

  useEffect(() => {
    setDisplayApiUrl(getApiBaseUrl());
  }, []);

  const refreshSummary = useCallback(async () => {
    try {
      const res = await api.getBrokerSummary(getAuthForActor(activeActor?.id));
      setSummary(res);
    } catch {
      // ignore background summary failure
    }
  }, [activeActor?.id, getAuthForActor]);

  useEffect(() => {
    refreshSummary();
  }, [refreshSummary, pathname]);

  const isHealthy = Boolean(health?.ok);

  const railItems = [
    {
      href: '/',
      label: 'AI Broker',
      mobileLabel: 'Broker',
      icon: MessageSquare,
      badge: null as string | null,
      dataLine: isHealthy
        ? health?.evm?.connected
          ? `EVM #${health.evm.chainId ?? 31337}`
          : 'Live'
        : 'Offline',
    },
    {
      href: '/buyer',
      label: 'Deal Room',
      mobileLabel: 'Deals',
      icon: Briefcase,
      badge: summary && summary.activeProjectsCount > 0 ? String(summary.activeProjectsCount) : null,
      dataLine: summary
        ? `${summary.balanceCredits.toLocaleString()} Cr · $${summary.balanceUsdc.toLocaleString()}`
        : 'Credits & Escrow',
    },
    {
      href: '/ideator',
      label: 'Idea Vault',
      mobileLabel: 'Vault',
      icon: Lightbulb,
      badge: summary ? String(summary.vaultIdeasCount) : null,
      dataLine: summary ? `${summary.vaultIdeasCount} vetted ideas` : 'Blind IP Vault',
    },
    {
      href: '/worker',
      label: 'Dispatch',
      mobileLabel: 'Tasks',
      icon: Cpu,
      badge: summary && summary.openTasksCount > 0 ? String(summary.openTasksCount) : null,
      dataLine: summary
        ? `${summary.openTasksCount} open · ${activeActor?.level ?? 'L1'}`
        : 'Clean-room tasks',
    },
    {
      href: '/jury',
      label: 'Jury & OSS',
      mobileLabel: 'Jury',
      icon: Scale,
      badge: summary && summary.juryQueueCount > 0 ? String(summary.juryQueueCount) : null,
      dataLine: summary
        ? `${summary.juryQueueCount} jury · ${summary.ossOpenCount} OSS`
        : 'L1 verification',
    },
    {
      href: '/agents',
      label: 'Agent API',
      mobileLabel: 'API',
      icon: Terminal,
      badge: null as string | null,
      dataLine: `${actors.length} actors · x-api-key`,
    },
  ];

  const currentItem =
    railItems.find((i) => (i.href === '/' ? pathname === '/' : pathname.startsWith(i.href))) ??
    railItems[0];

  return (
    <div className="min-h-screen bg-[var(--bg-canvas)] text-[var(--text-primary)] md:flex">
      {/* Desktop Calm Icon Rail — generous spacing, uncluttered count badges, hover flyouts */}
      <aside className="hidden md:flex md:w-[72px] md:shrink-0 md:flex-col md:items-center md:justify-between md:border-r md:border-zinc-200/80 md:bg-white md:py-5 dark:md:border-zinc-800/80 dark:md:bg-[#0D0D0F]">
        <div className="flex flex-col items-center gap-6">
          {/* Brand glyph */}
          <Link
            href="/"
            title="BrokerForge AI Broker"
            className="flex h-10 w-10 items-center justify-center rounded-xl border border-zinc-200 bg-zinc-50 text-zinc-900 transition hover:bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100 dark:hover:bg-zinc-800"
          >
            <svg viewBox="0 0 24 24" fill="none" className="h-[18px] w-[18px]" stroke="currentColor" strokeWidth="2">
              <path d="M12 2L3 7v10l9 5 9-5V7l-9-5z" />
              <path d="M12 22V12" />
              <path d="M21 7l-9 5-9-5" />
            </svg>
          </Link>

          {/* Side Icons */}
          <nav className="flex flex-col items-center gap-2.5" aria-label="Primary side navigation">
            {railItems.map((item) => {
              const Icon = item.icon;
              const active =
                item.href === '/' ? pathname === '/' : pathname.startsWith(item.href);
              return (
                <div
                  key={item.href}
                  className="relative"
                  onMouseEnter={() => setHoveredNav(item.href)}
                  onMouseLeave={() => setHoveredNav((prev) => (prev === item.href ? null : prev))}
                >
                  <Link
                    href={item.href}
                    aria-label={item.label}
                    className={cn(
                      'relative flex h-11 w-11 items-center justify-center rounded-xl transition',
                      active
                        ? 'bg-zinc-900 text-white shadow-sm dark:bg-zinc-100 dark:text-zinc-950'
                        : 'text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800/70 dark:hover:text-zinc-100'
                    )}
                  >
                    <Icon className="h-[18px] w-[18px]" />
                    {item.badge && (
                      <span
                        className={cn(
                          'absolute -right-1.5 -top-1 flex h-[18px] min-w-[18px] items-center justify-center rounded-full px-1 font-mono text-[9px] font-semibold ring-2 ring-white dark:ring-[#0D0D0F]',
                          active
                            ? 'bg-emerald-500 text-zinc-950'
                            : 'bg-zinc-200 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-200'
                        )}
                      >
                        {item.badge}
                      </span>
                    )}
                  </Link>

                  {/* Hover Flyout displaying only required metric */}
                  {hoveredNav === item.href && (
                    <div className="pointer-events-none absolute left-14 top-1/2 z-50 -translate-y-1/2 whitespace-nowrap rounded-xl border border-zinc-200 bg-white px-3.5 py-2 shadow-lg dark:border-zinc-800 dark:bg-zinc-950">
                      <div className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                        {item.label}
                      </div>
                      <div className="mt-0.5 font-mono text-[11px] text-zinc-500 dark:text-zinc-400">
                        {item.dataLine}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </nav>
        </div>

        {/* Bottom Rail Utility Icons: API/EVM Status + Theme */}
        <div className="relative flex flex-col items-center gap-3">
          <button
            type="button"
            onClick={() => setStatusOpen((v) => !v)}
            aria-label="System status"
            title={isHealthy ? 'API LIVE' : 'API OFFLINE'}
            className="flex h-10 w-10 items-center justify-center rounded-xl border border-zinc-200 bg-zinc-50 text-zinc-600 transition hover:bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
          >
            <span
              className={cn(
                'h-2 w-2 rounded-full',
                isHealthy ? 'bg-emerald-500' : 'bg-rose-500'
              )}
            />
          </button>

          {statusOpen && (
            <div className="absolute bottom-14 left-14 z-50 w-72 rounded-2xl border border-zinc-200 bg-white p-4 text-xs shadow-xl dark:border-zinc-800 dark:bg-zinc-950">
              <div className="flex items-center justify-between font-medium text-zinc-900 dark:text-zinc-100">
                <span>{isHealthy ? 'API LIVE' : 'API OFFLINE'}</span>
                <span className="font-mono text-[11px] text-emerald-600 dark:text-emerald-400">
                  {health?.evm?.connected ? `EVM #${health.evm.chainId ?? 31337}` : 'Off-chain'}
                </span>
              </div>
              {healthError ? (
                <div className="mt-2 font-mono text-[11px] text-rose-500">{healthError}</div>
              ) : (
                <div className="mt-2.5 space-y-1.5 font-mono text-[11px] text-zinc-500 dark:text-zinc-400">
                  <div>DB: {health?.postgres?.ok ? `ok (${health.postgres.latencyMs ?? 1}ms)` : 'check'}</div>
                  <div className="truncate">API: {displayApiUrl}</div>
                </div>
              )}
            </div>
          )}

          <button
            type="button"
            onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
            aria-label="Toggle slate theme"
            title="Toggle theme"
            className="flex h-10 w-10 items-center justify-center rounded-xl border border-zinc-200 bg-zinc-50 text-zinc-600 transition hover:bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
          >
            {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </button>
        </div>
      </aside>

      {/* Main Column */}
      <div className="flex min-w-0 flex-1 flex-col pb-20 md:pb-0">
        {/* Ultra-clean Calm Header — untruncated route title + breathable controls */}
        <header className="sticky top-0 z-30 border-b border-zinc-200/70 bg-[var(--bg-canvas)]/90 backdrop-blur dark:border-zinc-800/70">
          <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-4 px-5 sm:px-8 lg:px-12">
            <div className="flex shrink-0 items-center gap-2.5">
              <span className="whitespace-nowrap text-sm font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
                BrokerForge
              </span>
              <span className="text-zinc-300 dark:text-zinc-700">/</span>
              <span className="whitespace-nowrap text-xs font-medium text-zinc-500 dark:text-zinc-400">
                {currentItem.label}
              </span>
              <span
                title={isHealthy ? 'API LIVE' : 'API OFFLINE'}
                className="ml-1 hidden items-center gap-2 rounded-full border border-zinc-200 bg-white px-2.5 py-0.5 font-mono text-[10px] text-zinc-600 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400 sm:inline-flex"
              >
                <span
                  className={cn(
                    'h-1.5 w-1.5 rounded-full',
                    isHealthy ? 'bg-emerald-500' : 'bg-rose-500'
                  )}
                />
                <span>{isHealthy ? 'LIVE' : 'OFFLINE'}</span>
                {health?.evm?.connected && (
                  <span className="border-l border-zinc-200 pl-2 text-emerald-600 dark:border-zinc-700 dark:text-emerald-400">
                    EVM
                  </span>
                )}
              </span>
            </div>

            <div className="flex min-w-0 items-center gap-3">
              {summary && (
                <div className="hidden items-center gap-2.5 rounded-full border border-zinc-200/80 bg-white px-3 py-1 font-mono text-[11px] text-zinc-600 dark:border-zinc-800 dark:bg-zinc-900/70 dark:text-zinc-400 xl:flex">
                  <span className="tabular-nums">{summary.balanceCredits.toLocaleString()} Cr</span>
                  <span className="text-zinc-300 dark:text-zinc-700">·</span>
                  <span className="tabular-nums text-emerald-600 dark:text-emerald-400">
                    ${summary.balanceUsdc.toLocaleString()}
                  </span>
                </div>
              )}

              <div className="flex min-w-0 max-w-[165px] items-center gap-2 rounded-xl border border-zinc-200 bg-white px-3 py-1.5 dark:border-zinc-800 dark:bg-zinc-900 sm:max-w-[260px]">
                {activeActor?.actorKind === 'ai_agent' ? (
                  <Bot className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                ) : (
                  <User className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                )}
                <select
                  aria-label="Active Actor"
                  value={activeActor?.id ?? ''}
                  onChange={(e) => setActiveActorId(e.target.value)}
                  className="min-w-0 flex-1 truncate bg-transparent text-xs font-medium text-zinc-800 focus:outline-none dark:text-zinc-200"
                >
                  {actors.length === 0 ? (
                    <option value="">Loading...</option>
                  ) : (
                    actors.map((actor) => (
                      <option
                        key={actor.id}
                        value={actor.id}
                        className="bg-white text-zinc-900 dark:bg-zinc-900 dark:text-zinc-100"
                      >
                        {actor.displayName} · {actor.level}
                      </option>
                    ))
                  )}
                </select>
                {apiKeyOverride && (
                  <span className="hidden shrink-0 rounded bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[9px] text-emerald-600 dark:text-emerald-400 sm:inline">
                    KEY
                  </span>
                )}
              </div>

              <button
                type="button"
                onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
                aria-label="Toggle theme (mobile)"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-100 md:hidden dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300"
              >
                {theme === 'dark' ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
              </button>
            </div>
          </div>
        </header>

        <main className="mx-auto w-full max-w-6xl flex-1 px-5 py-7 sm:px-8 sm:py-10 lg:px-12 lg:py-12">
          {children}
        </main>
      </div>

      {/* Mobile Bottom Icon Rail */}
      <nav
        aria-label="Mobile side navigation"
        className="fixed bottom-0 left-0 right-0 z-40 grid grid-cols-6 border-t border-zinc-200/90 bg-white/95 px-2 py-2 backdrop-blur md:hidden dark:border-zinc-800/90 dark:bg-[#0D0D0F]/95"
      >
        {railItems.map((item) => {
          const Icon = item.icon;
          const active = item.href === '/' ? pathname === '/' : pathname.startsWith(item.href);
          return (
            <Link
              key={item.href}
              href={item.href}
              aria-label={item.label}
              className={cn(
                'relative flex flex-col items-center justify-center gap-1 rounded-lg py-1 text-[10px]',
                active
                  ? 'font-semibold text-zinc-900 dark:text-zinc-100'
                  : 'text-zinc-500 dark:text-zinc-400'
              )}
            >
              <Icon className="h-4 w-4" />
              <span className="max-w-full truncate px-0.5">{item.mobileLabel}</span>
            </Link>
          );
        })}
      </nav>
    </div>
  );
}

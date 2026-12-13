'use client';

import React, { useState } from 'react';
import { Check, ChevronDown, Copy, AlertTriangle, Loader2 } from 'lucide-react';

export function cn(...classes: Array<string | false | null | undefined>) {
  return classes.filter(Boolean).join(' ');
}

/** Standard calm input/select/textarea classes (8pt scale, airy tap targets). */
export const FIELD_CLASS =
  'w-full rounded-xl border border-zinc-200 bg-white px-3.5 py-2.5 text-[13px] text-zinc-900 placeholder:text-zinc-400 transition focus:border-zinc-400 focus:outline-none dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-100 dark:placeholder:text-zinc-500 dark:focus:border-zinc-600';

export function Card({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'min-w-0 rounded-2xl border border-zinc-200/90 bg-white dark:border-zinc-800/80 dark:bg-[#111113]',
        className
      )}
    >
      {children}
    </div>
  );
}

export function CardHeader({
  title,
  subtitle,
  action,
  className,
}: {
  title: string;
  subtitle?: string;
  action?: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'flex flex-col gap-3 border-b border-zinc-200/80 px-6 py-5 sm:flex-row sm:items-start sm:justify-between dark:border-zinc-800/80',
        className
      )}
    >
      <div className="min-w-0 flex-1 space-y-1">
        <h2 className="text-[15px] font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
          {title}
        </h2>
        {subtitle && (
          <p className="max-w-2xl text-[13px] leading-relaxed text-zinc-500 dark:text-zinc-400">
            {subtitle}
          </p>
        )}
      </div>
      {action && <div className="flex shrink-0 flex-wrap items-center gap-2.5">{action}</div>}
    </div>
  );
}

export function PageHeader({
  title,
  subtitle,
  action,
}: {
  title: string;
  subtitle: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between">
      <div className="min-w-0 space-y-2">
        <h1 className="text-2xl font-semibold tracking-tight text-zinc-900 sm:text-[28px] dark:text-zinc-50">
          {title}
        </h1>
        <p className="max-w-2xl text-sm leading-relaxed text-zinc-500 dark:text-zinc-400">
          {subtitle}
        </p>
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}

export type BadgeTone = 'slate' | 'blue' | 'emerald' | 'amber' | 'rose' | 'indigo';

const TONE_MAP: Record<BadgeTone, string> = {
  slate:
    'border-zinc-200 bg-zinc-100/80 text-zinc-700 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300',
  blue:
    'border-zinc-200 bg-zinc-100 text-zinc-800 dark:border-zinc-700/80 dark:bg-zinc-800/70 dark:text-zinc-200',
  emerald:
    'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-500/25 dark:bg-emerald-500/10 dark:text-emerald-300',
  amber:
    'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-500/25 dark:bg-amber-500/10 dark:text-amber-300',
  rose:
    'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-500/25 dark:bg-rose-500/10 dark:text-rose-300',
  indigo:
    'border-zinc-200 bg-zinc-100 text-zinc-800 dark:border-zinc-700/80 dark:bg-zinc-800/80 dark:text-zinc-200',
};

export function Badge({
  children,
  tone = 'slate',
  className,
}: {
  children: React.ReactNode;
  tone?: BadgeTone;
  className?: string;
}) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-md border px-2.5 py-0.5 font-mono text-[11px] font-medium leading-tight tracking-tight',
        TONE_MAP[tone],
        className
      )}
    >
      {children}
    </span>
  );
}

/** Unified Swiss Bento metric strip: replaces cramped individual bordered stat cards. */
export function MetricStrip({
  children,
  cols = 4,
}: {
  children: React.ReactNode;
  cols?: 3 | 4;
}) {
  return (
    <Card
      className={cn(
        'grid divide-y divide-zinc-200/80 overflow-hidden dark:divide-zinc-800/80',
        cols === 3
          ? 'sm:grid-cols-3 sm:divide-x sm:divide-y-0'
          : 'sm:grid-cols-2 sm:divide-x lg:grid-cols-4 lg:divide-y-0'
      )}
    >
      {children}
    </Card>
  );
}

export function MetricCell({
  label,
  value,
  sub,
  tone = 'slate',
  badge,
  progressPct,
  progressTone = 'emerald',
}: {
  label: string;
  value: string | number;
  sub?: string;
  tone?: BadgeTone;
  badge?: React.ReactNode;
  progressPct?: number;
  progressTone?: 'emerald' | 'amber';
}) {
  const accentText: Record<BadgeTone, string> = {
    slate: 'text-zinc-900 dark:text-zinc-50',
    blue: 'text-zinc-900 dark:text-zinc-50',
    emerald: 'text-emerald-600 dark:text-emerald-400',
    amber: 'text-amber-600 dark:text-amber-400',
    rose: 'text-rose-600 dark:text-rose-400',
    indigo: 'text-zinc-900 dark:text-zinc-100',
  };

  return (
    <div className="min-w-0 px-6 py-5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-zinc-500 dark:text-zinc-400">{label}</span>
        {badge}
      </div>
      <div
        className={cn(
          'mt-2 font-mono text-2xl font-semibold tracking-tight tabular-nums',
          accentText[tone]
        )}
      >
        {value}
      </div>
      {typeof progressPct === 'number' && (
        <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
          <div
            className={cn(
              'h-full rounded-full transition-all duration-300',
              progressTone === 'amber' ? 'bg-amber-500' : 'bg-emerald-500'
            )}
            style={{ width: `${Math.max(0, Math.min(100, progressPct))}%` }}
          />
        </div>
      )}
      {sub && (
        <p className="mt-1.5 text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">{sub}</p>
      )}
    </div>
  );
}

export function StatTile({
  label,
  value,
  sub,
  tone = 'slate',
}: {
  label: string;
  value: string | number;
  sub?: string;
  tone?: BadgeTone;
}) {
  return (
    <Card>
      <MetricCell label={label} value={value} sub={sub} tone={tone} />
    </Card>
  );
}

export function ScoreBar({
  label,
  score,
  tone,
}: {
  label: string;
  score: number;
  tone?: BadgeTone;
}) {
  const clamped = Math.max(0, Math.min(100, score));
  const resolvedTone: BadgeTone =
    tone ?? (clamped >= 75 ? 'emerald' : clamped >= 55 ? 'slate' : clamped >= 40 ? 'amber' : 'rose');
  const barColor: Record<BadgeTone, string> = {
    slate: 'bg-zinc-600 dark:bg-zinc-300',
    blue: 'bg-zinc-700 dark:bg-zinc-300',
    emerald: 'bg-emerald-500',
    amber: 'bg-amber-500',
    rose: 'bg-rose-500',
    indigo: 'bg-zinc-600 dark:bg-zinc-300',
  };

  return (
    <div className="min-w-0 space-y-2">
      <div className="flex items-center justify-between gap-3 text-xs">
        <span className="text-zinc-500 dark:text-zinc-400">{label}</span>
        <span className="font-mono font-medium tabular-nums text-zinc-900 dark:text-zinc-100">
          {clamped.toFixed(0)}/100
        </span>
      </div>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
        <div
          className={cn('h-full rounded-full transition-all duration-300', barColor[resolvedTone])}
          style={{ width: `${clamped}%` }}
        />
      </div>
    </div>
  );
}

export function HashPill({
  label,
  value,
  truncate = true,
}: {
  label?: string;
  value: string;
  truncate?: boolean;
}) {
  const [copied, setCopied] = useState(false);

  const display =
    truncate && value.length > 22 ? `${value.slice(0, 10)}...${value.slice(-8)}` : value;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // ignore clipboard permissions
    }
  };

  return (
    <button
      type="button"
      onClick={copy}
      title={`Copy ${value}`}
      className="inline-flex max-w-full items-center gap-2 rounded-lg border border-zinc-200 bg-zinc-50 px-2.5 py-1 font-mono text-[11px] text-zinc-700 transition hover:border-zinc-300 hover:bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:border-zinc-700 dark:hover:bg-zinc-800"
    >
      {label && <span className="shrink-0 text-zinc-500 dark:text-zinc-400">{label}:</span>}
      <span className={truncate ? 'truncate' : 'break-all text-left'}>{display}</span>
      {copied ? (
        <Check className="h-3 w-3 shrink-0 text-emerald-500" />
      ) : (
        <Copy className="h-3 w-3 shrink-0 text-zinc-400" />
      )}
    </button>
  );
}

export function ErrorBanner({
  error,
  onRetry,
}: {
  error: string | null;
  onRetry?: () => void;
}) {
  if (!error) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-rose-300 bg-rose-50 px-5 py-4 text-xs text-rose-800 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-200">
      <div className="flex items-start gap-3">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-500" />
        <div className="space-y-1">
          <div className="font-semibold">Backend Error</div>
          <div className="font-mono text-[11px] leading-relaxed opacity-90">{error}</div>
        </div>
      </div>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="rounded-lg border border-rose-400/50 bg-white/80 px-3 py-1.5 text-xs font-medium text-rose-800 hover:bg-white dark:bg-rose-950/60 dark:text-rose-200 dark:hover:bg-rose-900/60"
        >
          Retry
        </button>
      )}
    </div>
  );
}

export function LoadingInline({ label = 'Syncing...' }: { label?: string }) {
  return (
    <div className="flex items-center gap-2 text-xs text-zinc-500 dark:text-zinc-400">
      <Loader2 className="h-3.5 w-3.5 animate-spin text-zinc-500 dark:text-zinc-400" />
      <span>{label}</span>
    </div>
  );
}

export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-zinc-200 bg-zinc-50/60 px-8 py-12 text-center dark:border-zinc-800 dark:bg-zinc-900/30">
      <div className="text-sm font-medium text-zinc-900 dark:text-zinc-100">{title}</div>
      <p className="mt-2 max-w-md text-[13px] leading-relaxed text-zinc-500 dark:text-zinc-400">
        {description}
      </p>
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

export function JsonBlock({ data, maxHeight = 'max-h-64' }: { data: unknown; maxHeight?: string }) {
  return (
    <pre
      className={cn(
        'max-w-full overflow-auto whitespace-pre-wrap break-words rounded-xl border border-zinc-200 bg-zinc-950 p-4 font-mono text-[11px] leading-relaxed text-zinc-200 dark:border-zinc-800',
        maxHeight
      )}
    >
      {JSON.stringify(data, null, 2)}
    </pre>
  );
}

/** Calm progressive disclosure drawer for schemas, contracts, and raw test artifacts. */
export function DisclosurePanel({
  label,
  children,
  defaultOpen = false,
}: {
  label: string;
  children: React.ReactNode;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);

  return (
    <div className="rounded-xl border border-zinc-200/80 bg-zinc-50/50 dark:border-zinc-800/80 dark:bg-zinc-950/40">
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
        className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left text-xs font-medium text-zinc-600 transition hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100"
      >
        <span>{label}</span>
        <ChevronDown
          className={cn('h-3.5 w-3.5 shrink-0 transition-transform duration-200', open && 'rotate-180')}
        />
      </button>
      {open && (
        <div
          onClick={(e) => e.stopPropagation()}
          className="border-t border-zinc-200/80 p-4 dark:border-zinc-800/80"
        >
          {children}
        </div>
      )}
    </div>
  );
}

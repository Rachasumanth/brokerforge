'use client';

import React, { useState } from 'react';
import { Check, Copy } from 'lucide-react';

function renderInlineText(text: string): React.ReactNode[] {
  const tokens = text.split(/(`[^`]+`|\*\*[^*]+\*\*)/g);
  return tokens.map((tok, idx) => {
    if (tok.startsWith('**') && tok.endsWith('**') && tok.length > 4) {
      return (
        <strong key={idx} className="font-semibold text-zinc-900 dark:text-zinc-50">
          {tok.slice(2, -2)}
        </strong>
      );
    }
    if (tok.startsWith('`') && tok.endsWith('`') && tok.length > 2) {
      return (
        <code
          key={idx}
          className="rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-[12px] text-zinc-800 dark:bg-zinc-800 dark:text-zinc-200"
        >
          {tok.slice(1, -1)}
        </code>
      );
    }
    return <React.Fragment key={idx}>{tok}</React.Fragment>;
  });
}

function CodeFence({ lang, code }: { lang: string; code: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    } catch {
      // ignore
    }
  };

  return (
    <div className="my-2 overflow-hidden rounded-xl border border-zinc-200 bg-zinc-950 dark:border-zinc-800">
      <div className="flex items-center justify-between border-b border-zinc-800 px-3.5 py-1.5 font-mono text-[10px] uppercase text-zinc-400">
        <span>{lang || 'code'}</span>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-zinc-300 transition hover:bg-zinc-800"
        >
          {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
          <span>{copied ? 'Copied' : 'Copy'}</span>
        </button>
      </div>
      <pre className="overflow-x-auto p-3.5 font-mono text-xs leading-relaxed text-zinc-100">
        <code>{code}</code>
      </pre>
    </div>
  );
}

export function MarkdownView({ content }: { content: string }) {
  const segments = content.split(/```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g);
  const blocks: React.ReactNode[] = [];

  for (let i = 0; i < segments.length; i += 3) {
    const textBlock = segments[i] ?? '';
    const lang = segments[i + 1];
    const code = segments[i + 2];

    if (textBlock.trim()) {
      const lines = textBlock.split('\n');
      let listBuffer: { ordered: boolean; items: string[] } | null = null;

      const flushList = (key: string) => {
        if (!listBuffer) return;
        const Tag = listBuffer.ordered ? 'ol' : 'ul';
        blocks.push(
          <Tag
            key={key}
            className={
              listBuffer.ordered
                ? 'my-2 list-decimal space-y-1 pl-5 text-sm leading-relaxed'
                : 'my-2 list-disc space-y-1 pl-5 text-sm leading-relaxed'
            }
          >
            {listBuffer.items.map((item, j) => (
              <li key={j}>{renderInlineText(item)}</li>
            ))}
          </Tag>
        );
        listBuffer = null;
      };

      lines.forEach((line, lineIdx) => {
        const trimmed = line.trim();
        if (!trimmed) {
          flushList(`list-${i}-${lineIdx}`);
          return;
        }
        const ulMatch = trimmed.match(/^[-*]\s+(.*)$/);
        const olMatch = trimmed.match(/^\d+\.\s+(.*)$/);

        if (ulMatch) {
          if (listBuffer && listBuffer.ordered) flushList(`list-${i}-${lineIdx}`);
          if (!listBuffer) listBuffer = { ordered: false, items: [] };
          listBuffer.items.push(ulMatch[1]);
          return;
        }
        if (olMatch) {
          if (listBuffer && !listBuffer.ordered) flushList(`list-${i}-${lineIdx}`);
          if (!listBuffer) listBuffer = { ordered: true, items: [] };
          listBuffer.items.push(olMatch[1]);
          return;
        }

        flushList(`list-${i}-${lineIdx}`);

        if (trimmed.startsWith('### ')) {
          blocks.push(
            <h4
              key={`h3-${i}-${lineIdx}`}
              className="mt-3 text-xs font-semibold uppercase tracking-wide text-zinc-900 dark:text-zinc-100"
            >
              {renderInlineText(trimmed.slice(4))}
            </h4>
          );
        } else if (trimmed.startsWith('## ') || trimmed.startsWith('# ')) {
          const text = trimmed.replace(/^#+\s+/, '');
          blocks.push(
            <h3
              key={`h2-${i}-${lineIdx}`}
              className="mt-3 text-sm font-semibold text-zinc-900 dark:text-zinc-50"
            >
              {renderInlineText(text)}
            </h3>
          );
        } else {
          blocks.push(
            <p key={`p-${i}-${lineIdx}`} className="text-sm leading-relaxed">
              {renderInlineText(line)}
            </p>
          );
        }
      });

      flushList(`list-end-${i}`);
    }

    if (typeof code === 'string') {
      blocks.push(<CodeFence key={`code-${i}`} lang={lang || 'text'} code={code.trimEnd()} />);
    }
  }

  return <div className="space-y-2">{blocks}</div>;
}

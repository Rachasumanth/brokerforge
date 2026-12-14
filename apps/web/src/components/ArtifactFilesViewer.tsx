'use client';

import React, { useState } from 'react';
import { Check, Copy, FileCode2 } from 'lucide-react';
import { JsonBlock, cn } from '@/components/ui/Primitives';

function extractCodeFiles(artifact: Record<string, unknown>): Array<{ name: string; content: string }> {
  const entries: Array<{ name: string; content: string }> = [];
  for (const key of ['files', 'testFiles'] as const) {
    const group = artifact[key];
    if (group && typeof group === 'object' && !Array.isArray(group)) {
      for (const [name, val] of Object.entries(group as Record<string, unknown>)) {
        if (typeof val === 'string') {
          entries.push({ name, content: val });
        }
      }
    }
  }
  return entries;
}

export function ArtifactFilesViewer({
  artifact,
}: {
  artifact: Record<string, unknown>;
}) {
  const files = extractCodeFiles(artifact);
  const [selectedName, setSelectedName] = useState<string>(files[0]?.name ?? '');
  const [copied, setCopied] = useState<boolean>(false);

  if (files.length === 0) {
    return <JsonBlock data={artifact} maxHeight="max-h-56" />;
  }

  const activeFile = files.find((f) => f.name === selectedName) ?? files[0];

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(activeFile.content);
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    } catch {
      // ignore
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1.5">
          {files.map((f) => (
            <button
              key={f.name}
              type="button"
              onClick={() => setSelectedName(f.name)}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 font-mono text-[11px] transition',
                activeFile.name === f.name
                  ? 'border-zinc-900 bg-zinc-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-950'
                  : 'border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-300'
              )}
            >
              <FileCode2 className="h-3 w-3" />
              <span>{f.name}</span>
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 px-2.5 py-1 font-mono text-[10px] text-zinc-600 hover:bg-zinc-50 dark:border-zinc-800 dark:text-zinc-300"
        >
          {copied ? <Check className="h-3 w-3 text-emerald-500" /> : <Copy className="h-3 w-3" />}
          <span>{copied ? 'Copied' : 'Copy File'}</span>
        </button>
      </div>

      <pre className="max-h-64 overflow-auto rounded-xl border border-zinc-200 bg-zinc-950 p-3.5 font-mono text-[11px] leading-relaxed text-zinc-100 dark:border-zinc-800">
        <code>{activeFile.content}</code>
      </pre>
    </div>
  );
}

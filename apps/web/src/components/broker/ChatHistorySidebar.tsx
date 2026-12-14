'use client';

import React, { useState } from 'react';
import type { BrokerChat } from '@brokerforge/shared';
import {
  Check,
  MessageSquare,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { cn } from '@/components/ui/Primitives';

interface ChatHistorySidebarProps {
  chats: BrokerChat[];
  activeChatId: string | null;
  searchQuery: string;
  onSearchChange: (q: string) => void;
  onSelectChat: (chatId: string) => void;
  onNewChat: () => void;
  onRenameChat: (chatId: string, title: string) => Promise<void>;
  onTogglePin: (chatId: string, pinned: boolean) => Promise<void>;
  onDeleteChat: (chatId: string) => Promise<void>;
  loading?: boolean;
}

export function ChatHistorySidebar({
  chats,
  activeChatId,
  searchQuery,
  onSearchChange,
  onSelectChat,
  onNewChat,
  onRenameChat,
  onTogglePin,
  onDeleteChat,
  loading,
}: ChatHistorySidebarProps) {
  const [editingChatId, setEditingChatId] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState<string>('');

  const startRename = (chat: BrokerChat) => {
    setEditingChatId(chat.id);
    setDraftTitle(chat.title);
  };

  const commitRename = async (chatId: string) => {
    const clean = draftTitle.trim();
    if (clean) {
      await onRenameChat(chatId, clean);
    }
    setEditingChatId(null);
  };

  return (
    <div className="flex h-full flex-col gap-3 rounded-2xl border border-zinc-200/90 bg-white p-3.5 dark:border-zinc-800/80 dark:bg-[#111113]">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
          Past Chats ({chats.length})
        </span>
        <button
          type="button"
          onClick={onNewChat}
          className="inline-flex items-center gap-1 rounded-lg bg-zinc-900 px-2.5 py-1.5 text-[11px] font-medium text-white transition hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-950 dark:hover:bg-white"
        >
          <Plus className="h-3 w-3" />
          <span>New</span>
        </button>
      </div>

      <div className="relative">
        <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-zinc-400" />
        <input
          type="text"
          value={searchQuery}
          onChange={(e) => onSearchChange(e.target.value)}
          placeholder="Search threads..."
          aria-label="Search past chats"
          className="w-full rounded-xl border border-zinc-200 bg-zinc-50 py-1.5 pl-8 pr-3 text-xs text-zinc-900 placeholder:text-zinc-400 focus:border-zinc-400 focus:outline-none dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-100"
        />
      </div>

      <div className="flex-1 space-y-1.5 overflow-y-auto pr-0.5">
        {loading && chats.length === 0 ? (
          <div className="py-6 text-center text-xs text-zinc-400">Loading threads...</div>
        ) : chats.length === 0 ? (
          <div className="rounded-xl border border-dashed border-zinc-200 p-4 text-center text-xs text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
            No saved chats yet. Start typing below to save a thread.
          </div>
        ) : (
          chats.map((chat) => {
            const active = chat.id === activeChatId;
            const editing = editingChatId === chat.id;
            return (
              <div
                key={chat.id}
                className={cn(
                  'group rounded-xl border p-2.5 transition',
                  active
                    ? 'border-zinc-400 bg-zinc-100/80 dark:border-zinc-600 dark:bg-zinc-900'
                    : 'border-transparent hover:border-zinc-200 hover:bg-zinc-50 dark:hover:border-zinc-800 dark:hover:bg-zinc-900/50'
                )}
              >
                {editing ? (
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      value={draftTitle}
                      onChange={(e) => setDraftTitle(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') commitRename(chat.id);
                        if (e.key === 'Escape') setEditingChatId(null);
                      }}
                      autoFocus
                      className="min-w-0 flex-1 rounded-lg border border-zinc-300 bg-white px-2 py-1 text-xs dark:border-zinc-700 dark:bg-zinc-950"
                    />
                    <button
                      type="button"
                      onClick={() => commitRename(chat.id)}
                      aria-label="Save title"
                      className="rounded p-1 text-emerald-600 hover:bg-emerald-500/10"
                    >
                      <Check className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditingChatId(null)}
                      aria-label="Cancel rename"
                      className="rounded p-1 text-zinc-400 hover:bg-zinc-500/10"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ) : (
                  <div className="flex items-start justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => onSelectChat(chat.id)}
                      className="min-w-0 flex-1 text-left"
                    >
                      <div className="flex items-center gap-1.5">
                        {chat.pinned && (
                          <Pin className="h-3 w-3 shrink-0 text-amber-500" />
                        )}
                        <MessageSquare className="h-3 w-3 shrink-0 text-zinc-400" />
                        <span className="truncate text-xs font-medium text-zinc-900 dark:text-zinc-100">
                          {chat.title}
                        </span>
                      </div>
                      <div className="mt-1 flex items-center gap-2 font-mono text-[10px] text-zinc-400">
                        <span>{chat.messageCount ?? 0} msgs</span>
                        <span>·</span>
                        <span>{new Date(chat.updatedAt).toLocaleDateString()}</span>
                      </div>
                    </button>

                    <div className="flex shrink-0 items-center gap-0.5 opacity-100 sm:opacity-0 sm:group-hover:opacity-100">
                      <button
                        type="button"
                        onClick={() => onTogglePin(chat.id, !chat.pinned)}
                        title={chat.pinned ? 'Unpin chat' : 'Pin chat'}
                        aria-label={chat.pinned ? 'Unpin chat' : 'Pin chat'}
                        className="rounded p-1 text-zinc-400 hover:bg-zinc-200/70 hover:text-zinc-800 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
                      >
                        {chat.pinned ? (
                          <PinOff className="h-3 w-3" />
                        ) : (
                          <Pin className="h-3 w-3" />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => startRename(chat)}
                        title="Rename chat"
                        aria-label="Rename chat"
                        className="rounded p-1 text-zinc-400 hover:bg-zinc-200/70 hover:text-zinc-800 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
                      >
                        <Pencil className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => onDeleteChat(chat.id)}
                        title="Delete chat"
                        aria-label="Delete chat"
                        className="rounded p-1 text-zinc-400 hover:bg-rose-500/10 hover:text-rose-600"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}

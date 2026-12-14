'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import type {
  BlindIdeaTeaser,
  BrokerChat,
  BrokerChatMessage,
  ChatReference,
  CleanRoomTaskPacket,
  ComparisonBenchmark,
  IdeaAuditResult,
  OssTicket,
  VaultIdea,
} from '@brokerforge/shared';
import {
  ArrowRight,
  ArrowUp,
  AtSign,
  Bot,
  Check,
  Coins,
  Copy,
  Cpu,
  Download,
  FileText,
  History,
  Image as ImageIcon,
  Link2,
  Lock,
  Mic,
  MicOff,
  Paperclip,
  Pencil,
  Play,
  RefreshCw,
  RotateCcw,
  Share2,
  ShieldCheck,
  Sparkles,
  Square,
  ThumbsDown,
  ThumbsUp,
  Unlock,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { useApp } from '@/components/AppContext';
import { ChatHistorySidebar } from '@/components/broker/ChatHistorySidebar';
import { MarkdownView } from '@/components/broker/MarkdownView';
import {
  api,
  BrokerChatResponse,
  IncomingChatAttachment,
  SettleProjectResponse,
} from '@/lib/api';
import { Badge, ErrorBanner, HashPill, LoadingInline, ScoreBar, cn } from '@/components/ui/Primitives';

interface DraftAttachment extends IncomingChatAttachment {
  id: string;
  isImage: boolean;
  previewUrl?: string;
}

const STARTER_PROMPTS = [
  {
    label: 'Match a hidden vault idea',
    prompt: 'Find a blind-matched vault idea for a $3,000 devtools webhook product',
  },
  {
    label: 'Compare cost vs Upwork & Cursor',
    prompt: 'Compare BrokerForge vs Upwork vs Cursor for $3,500 fintech MVP',
  },
  {
    label: 'Audit a raw startup idea',
    prompt:
      'Audit my idea: Automated eBPF runtime compliance drift collector that snapshots container digests for SOC2 audits',
  },
  {
    label: 'Check clean-room tasks or L1 queue',
    prompt: 'Show open clean-room tasks and proving ground status for my account',
  },
];

function triggerBlobDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function fileToDraftAttachment(file: File): Promise<DraftAttachment> {
  const mime = file.type || 'application/octet-stream';
  const isImage = mime.startsWith('image/');
  const isTextLike =
    mime.startsWith('text/') ||
    /\.(txt|md|markdown|json|csv|ts|tsx|js|jsx|py|rs|go|sol|sql|yaml|yml|toml|diff|patch)$/i.test(
      file.name
    );

  if (isTextLike && !isImage) {
    const textContent = await file.text();
    return {
      id: `att_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name: file.name,
      mimeType: mime === 'application/octet-stream' ? 'text/plain' : mime,
      sizeBytes: file.size,
      textContent,
      isImage: false,
    };
  }

  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error(`Failed to read ${file.name}`));
    reader.readAsDataURL(file);
  });

  return {
    id: `att_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    name: file.name,
    mimeType: mime,
    sizeBytes: file.size,
    dataBase64: dataUrl,
    isImage,
    previewUrl: isImage ? dataUrl : undefined,
  };
}

export default function AiBrokerChatHome() {
  const { actors, activeActor, setActiveActorId, getAuthForActor, refreshActors } = useApp();

  // Past chats & active thread state
  const [chats, setChats] = useState<BrokerChat[]>([]);
  const [chatsLoading, setChatsLoading] = useState<boolean>(false);
  const [chatSearch, setChatSearch] = useState<string>('');
  const [historyOpen, setHistoryOpen] = useState<boolean>(true);
  const [activeChat, setActiveChat] = useState<BrokerChat | null>(null);
  const [messages, setMessages] = useState<BrokerChatMessage[]>([]);
  const [sharedView, setSharedView] = useState<{
    chat: BrokerChat;
    ownerDisplayName: string;
    messages: BrokerChatMessage[];
  } | null>(null);

  // Composer state
  const [input, setInput] = useState<string>('');
  const [draftAttachments, setDraftAttachments] = useState<DraftAttachment[]>([]);
  const [draftReferences, setDraftReferences] = useState<ChatReference[]>([]);
  const [refPickerOpen, setRefPickerOpen] = useState<boolean>(false);
  const [refSearch, setRefSearch] = useState<string>('');
  const [availableRefs, setAvailableRefs] = useState<ChatReference[]>([]);
  const [refsLoading, setRefsLoading] = useState<boolean>(false);
  const [shareMenuOpen, setShareMenuOpen] = useState<boolean>(false);
  const [shareNotice, setShareNotice] = useState<string | null>(null);
  const [exportBusy, setExportBusy] = useState<string | null>(null);

  // Edit / Copy / Voice state
  const [editingMsgId, setEditingMsgId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState<string>('');
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);
  const [speakingMsgId, setSpeakingMsgId] = useState<string | null>(null);
  const [listening, setListening] = useState<boolean>(false);
  const [voiceStatus, setVoiceStatus] = useState<string | null>(null);

  const [sending, setSending] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  // Inline action states inside chat cards
  const [unlockedByIdeaId, setUnlockedByIdeaId] = useState<
    Record<
      string,
      {
        idea: VaultIdea;
        projectId?: string;
        desiredAsset?: 'raw_idea' | 'polished_product';
        commissioned?: boolean;
        settled?: SettleProjectResponse;
      }
    >
  >({});
  const [busyActionId, setBusyActionId] = useState<string | null>(null);
  const [claimedTaskIds, setClaimedTaskIds] = useState<Record<string, boolean>>({});
  const [savedIdeaMap, setSavedIdeaMap] = useState<Record<string, VaultIdea>>({});

  const endRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const recognitionRef = useRef<{ stop: () => void } | null>(null);

  const loadChats = useCallback(
    async (queryStr?: string) => {
      if (!activeActor?.id) return;
      setChatsLoading(true);
      try {
        const res = await api.listBrokerChats(queryStr, getAuthForActor(activeActor.id));
        setChats(res.chats);
      } catch {
        // background load
      } finally {
        setChatsLoading(false);
      }
    },
    [activeActor?.id, getAuthForActor]
  );

  const loadChatThread = useCallback(
    async (chatId: string) => {
      if (!activeActor?.id) return;
      try {
        const res = await api.getBrokerChat(chatId, getAuthForActor(activeActor.id));
        setActiveChat(res.chat);
        setMessages(res.messages);
        setSharedView(null);
        setError(null);
        if (typeof window !== 'undefined') {
          const url = new URL(window.location.href);
          url.searchParams.set('chat', chatId);
          url.searchParams.delete('share');
          window.history.replaceState({}, '', url.toString());
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to load chat thread');
      }
    },
    [activeActor?.id, getAuthForActor]
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const shareToken = params.get('share');
    if (shareToken) {
      api
        .getSharedBrokerChat(shareToken)
        .then((res) => {
          setSharedView(res);
          setActiveChat(res.chat);
          setMessages(res.messages);
        })
        .catch((err) => {
          setError(err instanceof Error ? err.message : 'Shared chat link unavailable');
        });
    }
  }, []);

  useEffect(() => {
    if (!activeActor?.id) return;
    loadChats(chatSearch);
  }, [activeActor?.id, chatSearch, loadChats]);

  useEffect(() => {
    if (typeof window === 'undefined' || !activeActor?.id) return;
    const params = new URLSearchParams(window.location.search);
    if (params.get('share')) return;
    const chatParam = params.get('chat');
    if (chatParam && chats.some((c) => c.id === chatParam) && activeChat?.id !== chatParam) {
      loadChatThread(chatParam);
    }
  }, [activeActor?.id, chats, activeChat?.id, loadChatThread]);

  useEffect(() => {
    if (messages.length > 0) {
      endRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages.length]);

  useEffect(() => {
    if (!refPickerOpen || !activeActor?.id) return;
    setRefsLoading(true);
    api
      .listBrokerReferences(refSearch, getAuthForActor(activeActor.id))
      .then((res) => setAvailableRefs(res.references))
      .catch(() => setAvailableRefs([]))
      .finally(() => setRefsLoading(false));
  }, [refPickerOpen, refSearch, activeActor?.id, getAuthForActor]);

  const handleFilesSelected = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setError(null);
    try {
      const converted: DraftAttachment[] = [];
      for (const file of Array.from(files).slice(0, 6 - draftAttachments.length)) {
        if (file.size > 6 * 1024 * 1024) {
          throw new Error(`"${file.name}" exceeds 6 MB limit.`);
        }
        converted.push(await fileToDraftAttachment(file));
      }
      setDraftAttachments((prev) => [...prev, ...converted].slice(0, 6));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not attach file');
    }
  };

  const handlePaste = async (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const files = e.clipboardData?.files;
    if (files && files.length > 0) {
      e.preventDefault();
      await handleFilesSelected(files);
    }
  };

  const toggleVoiceInput = () => {
    if (listening && recognitionRef.current) {
      recognitionRef.current.stop();
      setListening(false);
      return;
    }

    const win = window as unknown as {
      SpeechRecognition?: new () => {
        continuous: boolean;
        interimResults: boolean;
        lang: string;
        onresult: ((e: { results: ArrayLike<{ 0: { transcript: string }; isFinal: boolean }> }) => void) | null;
        onerror: ((e: { error: string }) => void) | null;
        onend: (() => void) | null;
        start: () => void;
        stop: () => void;
      };
      webkitSpeechRecognition?: new () => {
        continuous: boolean;
        interimResults: boolean;
        lang: string;
        onresult: ((e: { results: ArrayLike<{ 0: { transcript: string }; isFinal: boolean }> }) => void) | null;
        onerror: ((e: { error: string }) => void) | null;
        onend: (() => void) | null;
        start: () => void;
        stop: () => void;
      };
    };

    const SpeechRec = win.SpeechRecognition || win.webkitSpeechRecognition;
    if (!SpeechRec) {
      setVoiceStatus('Voice dictation requires Chrome/Edge Web Speech API; unavailable in this browser.');
      return;
    }

    try {
      const rec = new SpeechRec();
      rec.continuous = true;
      rec.interimResults = true;
      rec.lang = 'en-US';
      const baseText = input.trim();

      rec.onresult = (event) => {
        let finalTranscript = '';
        for (let i = 0; i < event.results.length; i++) {
          finalTranscript += event.results[i][0].transcript + ' ';
        }
        setInput([baseText, finalTranscript.trim()].filter(Boolean).join(' '));
      };
      rec.onerror = (event) => {
        setVoiceStatus(`Microphone error: ${event.error}`);
        setListening(false);
      };
      rec.onend = () => {
        setListening(false);
      };

      recognitionRef.current = rec;
      rec.start();
      setListening(true);
      setVoiceStatus(null);
    } catch {
      setVoiceStatus('Could not start voice recognition.');
      setListening(false);
    }
  };

  const toggleSpeak = (msgId: string, text: string) => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    if (speakingMsgId === msgId) {
      window.speechSynthesis.cancel();
      setSpeakingMsgId(null);
      return;
    }
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text);
    utter.onend = () => setSpeakingMsgId(null);
    utter.onerror = () => setSpeakingMsgId(null);
    setSpeakingMsgId(msgId);
    window.speechSynthesis.speak(utter);
  };

  const startNewChat = () => {
    setActiveChat(null);
    setMessages([]);
    setSharedView(null);
    setEditingMsgId(null);
    setError(null);
    setShareNotice(null);
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      url.searchParams.delete('chat');
      url.searchParams.delete('share');
      window.history.replaceState({}, '', url.toString());
    }
  };

  const stopGeneration = () => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    setSending(false);
  };

  const sendMessage = async (opts?: {
    overrideText?: string;
    editFromMessageId?: string;
    regenerateMessageId?: string;
  }) => {
    const text = (opts?.overrideText ?? input).trim();
    if ((!text && draftAttachments.length === 0 && !opts?.regenerateMessageId) || sending) return;

    setError(null);
    setSharedView(null);

    if (!opts?.overrideText && !opts?.editFromMessageId && !opts?.regenerateMessageId) {
      setInput('');
    }

    const controller = new AbortController();
    abortControllerRef.current = controller;
    setSending(true);

    // Optimistic preview when starting/appending
    const attachmentsToSend =
      opts?.editFromMessageId || opts?.regenerateMessageId ? [] : draftAttachments;
    const refsToSend =
      opts?.editFromMessageId || opts?.regenerateMessageId ? [] : draftReferences;

    if (!opts?.editFromMessageId && !opts?.regenerateMessageId) {
      const optimisticUser: BrokerChatMessage = {
        id: `tmp_u_${Date.now()}`,
        chatId: activeChat?.id ?? '00000000-0000-4000-8000-000000000000',
        seq: messages.length + 1,
        role: 'user',
        content: text || '(Uploaded attachments)',
        providerUsed: null,
        intent: null,
        attachments: attachmentsToSend.map((a) => ({
          id: a.id,
          name: a.name,
          mimeType: a.mimeType,
          sizeBytes: a.sizeBytes ?? 0,
          kind: a.isImage ? 'image' : 'document',
          previewDataUrl: a.previewUrl,
        })),
        references: refsToSend,
        payload: {},
        feedback: null,
        editedAt: null,
        createdAt: new Date().toISOString(),
      };
      setMessages((prev) => [...prev, optimisticUser]);
    }

    try {
      const res = await api.chatWithBroker(
        {
          chatId: activeChat?.id,
          editFromMessageId: opts?.editFromMessageId,
          regenerateMessageId: opts?.regenerateMessageId,
          message: text || 'Analyze attached files/images',
          history: messages.slice(-8).map((m) => ({ role: m.role, content: m.content })),
          attachments: attachmentsToSend.map(({ name, mimeType, sizeBytes, dataBase64, textContent }) => ({
            name,
            mimeType,
            sizeBytes,
            dataBase64,
            textContent,
          })),
          references: refsToSend,
        },
        getAuthForActor(activeActor?.id),
        controller.signal
      );

      setActiveChat(res.chat);
      setMessages(res.messages);
      if (!opts?.editFromMessageId && !opts?.regenerateMessageId) {
        setDraftAttachments([]);
        setDraftReferences([]);
      }
      setEditingMsgId(null);
      if (typeof window !== 'undefined' && res.chatId) {
        const url = new URL(window.location.href);
        url.searchParams.set('chat', res.chatId);
        window.history.replaceState({}, '', url.toString());
      }
      await loadChats(chatSearch);
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        setError(err instanceof Error ? err.message : 'AI Broker failed to respond');
      }
    } finally {
      abortControllerRef.current = null;
      setSending(false);
    }
  };

  const handleRenameChat = async (chatId: string, title: string) => {
    const res = await api.updateBrokerChat(chatId, { title }, getAuthForActor(activeActor?.id));
    if (activeChat?.id === chatId) setActiveChat(res.chat);
    await loadChats(chatSearch);
  };

  const handleTogglePin = async (chatId: string, pinned: boolean) => {
    const res = await api.updateBrokerChat(chatId, { pinned }, getAuthForActor(activeActor?.id));
    if (activeChat?.id === chatId) setActiveChat(res.chat);
    await loadChats(chatSearch);
  };

  const handleDeleteChat = async (chatId: string) => {
    await api.deleteBrokerChat(chatId, getAuthForActor(activeActor?.id));
    if (activeChat?.id === chatId) {
      startNewChat();
    }
    await loadChats(chatSearch);
  };

  const handleExport = async (format: 'pdf' | 'docx' | 'md') => {
    if (!activeChat?.id) return;
    setExportBusy(format);
    setError(null);
    try {
      const { blob, filename } = await api.exportBrokerChat(
        activeChat.id,
        format,
        getAuthForActor(activeActor?.id)
      );
      triggerBlobDownload(blob, filename);
      setShareMenuOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : `Failed to export ${format.toUpperCase()}`);
    } finally {
      setExportBusy(null);
    }
  };

  const handleToggleShareLink = async (enableShare: boolean) => {
    if (!activeChat?.id) return;
    setError(null);
    try {
      const res = await api.updateBrokerChat(
        activeChat.id,
        { enableShare },
        getAuthForActor(activeActor?.id)
      );
      setActiveChat(res.chat);
      if (enableShare && res.chat.shareToken && typeof window !== 'undefined') {
        const shareUrl = `${window.location.origin}/?share=${res.chat.shareToken}`;
        await navigator.clipboard.writeText(shareUrl).catch(() => {});
        setShareNotice(`Share link copied: ${shareUrl}`);
      } else {
        setShareNotice('Share link revoked.');
      }
      await loadChats(chatSearch);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update share link');
    }
  };

  const handleCopyMessage = async (msgId: string, content: string) => {
    try {
      await navigator.clipboard.writeText(content);
      setCopiedMsgId(msgId);
      setTimeout(() => setCopiedMsgId(null), 1500);
    } catch {
      // ignore
    }
  };

  const handleFeedback = async (msgId: string, next: 'up' | 'down') => {
    if (!activeActor?.id || msgId.startsWith('tmp_')) return;
    const target = messages.find((m) => m.id === msgId);
    const value = target?.feedback === next ? null : next;
    try {
      const res = await api.setChatMessageFeedback(msgId, value, getAuthForActor(activeActor.id));
      setMessages((prev) => prev.map((m) => (m.id === msgId ? res.message : m)));
    } catch {
      // ignore
    }
  };

  const resolveBuyerActor = () => {
    if (activeActor?.roles.includes('buyer')) return activeActor;
    return actors.find((a) => a.roles.includes('buyer')) ?? null;
  };

  const resolveIdeatorActor = () => {
    if (activeActor?.roles.includes('ideator')) return activeActor;
    return actors.find((a) => a.roles.includes('ideator')) ?? null;
  };

  const handleUnlockInChat = async (
    teaser: BlindIdeaTeaser,
    desiredAsset: 'raw_idea' | 'polished_product' = 'polished_product',
    budgetUsd = 2800
  ) => {
    const buyer = resolveBuyerActor();
    if (!buyer) return;
    setBusyActionId(`unlock:${teaser.ideaId}`);
    setError(null);
    try {
      if (activeActor?.id !== buyer.id) setActiveActorId(buyer.id);
      const res = await api.unlockIdea(
        {
          buyerId: buyer.id,
          ideaId: teaser.ideaId,
          exclusiveLock: true,
          desiredAsset,
          budgetUsd,
          timelineDays: 10,
        },
        getAuthForActor(buyer.id)
      );
      setUnlockedByIdeaId((prev) => ({
        ...prev,
        [teaser.ideaId]: { idea: res.idea, projectId: res.project?.id, desiredAsset },
      }));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to unlock idea');
    } finally {
      setBusyActionId(null);
    }
  };

  const handleCommissionInChat = async (ideaId: string, projectId: string) => {
    const buyer = resolveBuyerActor();
    if (!buyer) return;
    setBusyActionId(`commission:${projectId}`);
    setError(null);
    try {
      await api.commissionProject(projectId, {}, getAuthForActor(buyer.id));
      setUnlockedByIdeaId((prev) => ({
        ...prev,
        [ideaId]: { ...prev[ideaId], commissioned: true },
      }));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to commission project');
    } finally {
      setBusyActionId(null);
    }
  };

  const handleSettleInChat = async (ideaId: string, projectId: string) => {
    const buyer = resolveBuyerActor();
    if (!buyer) return;
    setBusyActionId(`settle:${projectId}`);
    setError(null);
    try {
      const settled = await api.settleProject(projectId, getAuthForActor(buyer.id));
      setUnlockedByIdeaId((prev) => ({
        ...prev,
        [ideaId]: { ...prev[ideaId], settled },
      }));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Settlement failed');
    } finally {
      setBusyActionId(null);
    }
  };

  const handleSaveAuditedIdea = async (
    msgId: string,
    draft: NonNullable<BrokerChatResponse['payload']['draftIdea']>
  ) => {
    const ideator = resolveIdeatorActor();
    if (!ideator) return;
    setBusyActionId(`save:${msgId}`);
    setError(null);
    try {
      if (activeActor?.id !== ideator.id) setActiveActorId(ideator.id);
      const res = await api.submitIdea(
        {
          ideatorId: ideator.id,
          ...draft,
        },
        getAuthForActor(ideator.id)
      );
      setSavedIdeaMap((prev) => ({ ...prev, [msgId]: res.idea }));
      await refreshActors();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save idea to vault');
    } finally {
      setBusyActionId(null);
    }
  };

  const handleClaimTaskInChat = async (taskId: string) => {
    if (!activeActor) return;
    setBusyActionId(`claim:${taskId}`);
    setError(null);
    try {
      await api.claimTask(taskId, getAuthForActor(activeActor.id));
      setClaimedTaskIds((prev) => ({ ...prev, [taskId]: true }));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not claim packet');
    } finally {
      setBusyActionId(null);
    }
  };

  return (
    <div className="grid gap-6 lg:grid-cols-12">
      {/* Left Persistent Past Chats Sidebar */}
      {historyOpen && (
        <aside className="lg:col-span-4 xl:col-span-3">
          <div className="lg:sticky lg:top-24 lg:h-[calc(100vh-8rem)]">
            <ChatHistorySidebar
              chats={chats}
              activeChatId={activeChat?.id ?? null}
              searchQuery={chatSearch}
              onSearchChange={setChatSearch}
              onSelectChat={loadChatThread}
              onNewChat={startNewChat}
              onRenameChat={handleRenameChat}
              onTogglePin={handleTogglePin}
              onDeleteChat={handleDeleteChat}
              loading={chatsLoading}
            />
          </div>
        </aside>
      )}

      {/* Main Conversation Workspace */}
      <div
        className={cn(
          'flex min-h-[calc(100vh-11rem)] flex-col justify-between gap-6',
          historyOpen ? 'lg:col-span-8 xl:col-span-9' : 'lg:col-span-12'
        )}
      >
        <div className="flex-1 space-y-6">
          {/* Top Thread Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-200/70 pb-3 dark:border-zinc-800/70">
            <div className="flex min-w-0 items-center gap-2.5">
              <button
                type="button"
                onClick={() => setHistoryOpen((v) => !v)}
                className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-200 bg-white px-3 py-1.5 text-xs font-medium text-zinc-700 transition hover:bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200"
              >
                <History className="h-3.5 w-3.5" />
                <span>{historyOpen ? 'Hide History' : 'Past Chats'}</span>
              </button>
              <span className="truncate font-mono text-[11px] text-zinc-500">
                {sharedView
                  ? `Shared snapshot by ${sharedView.ownerDisplayName}`
                  : activeChat
                    ? `${activeChat.title} (${messages.length} turns)`
                    : 'New AI Broker Session'}
              </span>
            </div>

            <div className="relative flex flex-wrap items-center gap-2">
              {activeChat && !sharedView && (
                <>
                  <button
                    type="button"
                    onClick={() => setShareMenuOpen((v) => !v)}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-200 bg-white px-3 py-1.5 text-xs font-medium text-zinc-700 transition hover:bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200"
                  >
                    <Share2 className="h-3.5 w-3.5" />
                    <span>Share / Export</span>
                  </button>

                  {shareMenuOpen && (
                    <div className="absolute right-0 top-10 z-40 w-64 space-y-2 rounded-2xl border border-zinc-200 bg-white p-3 text-xs shadow-xl dark:border-zinc-800 dark:bg-zinc-950">
                      <div className="px-1 font-mono text-[10px] uppercase text-zinc-500">
                        Export Conversation
                      </div>
                      <button
                        type="button"
                        disabled={Boolean(exportBusy)}
                        onClick={() => handleExport('pdf')}
                        className="flex w-full items-center justify-between rounded-xl px-3 py-2 text-left text-zinc-800 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-900"
                      >
                        <span className="inline-flex items-center gap-2">
                          <Download className="h-3.5 w-3.5 text-rose-500" />
                          Download PDF (.pdf)
                        </span>
                        {exportBusy === 'pdf' && <span className="text-[10px]">...</span>}
                      </button>
                      <button
                        type="button"
                        disabled={Boolean(exportBusy)}
                        onClick={() => handleExport('docx')}
                        className="flex w-full items-center justify-between rounded-xl px-3 py-2 text-left text-zinc-800 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-900"
                      >
                        <span className="inline-flex items-center gap-2">
                          <FileText className="h-3.5 w-3.5 text-blue-500" />
                          Download Word (.docx)
                        </span>
                        {exportBusy === 'docx' && <span className="text-[10px]">...</span>}
                      </button>
                      <button
                        type="button"
                        disabled={Boolean(exportBusy)}
                        onClick={() => handleExport('md')}
                        className="flex w-full items-center justify-between rounded-xl px-3 py-2 text-left text-zinc-800 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-900"
                      >
                        <span className="inline-flex items-center gap-2">
                          <FileText className="h-3.5 w-3.5 text-emerald-500" />
                          Download Markdown (.md)
                        </span>
                        {exportBusy === 'md' && <span className="text-[10px]">...</span>}
                      </button>
                      <div className="border-t border-zinc-200/80 pt-2 dark:border-zinc-800">
                        {activeChat.shareToken ? (
                          <div className="space-y-1.5">
                            <button
                              type="button"
                              onClick={() => handleToggleShareLink(true)}
                              className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-emerald-600 hover:bg-emerald-500/10"
                            >
                              <Link2 className="h-3.5 w-3.5" />
                              Copy Share URL
                            </button>
                            <button
                              type="button"
                              onClick={() => handleToggleShareLink(false)}
                              className="flex w-full items-center gap-2 rounded-xl px-3 py-1.5 text-left text-rose-500 hover:bg-rose-500/10"
                            >
                              <X className="h-3.5 w-3.5" />
                              Revoke Share Link
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => handleToggleShareLink(true)}
                            className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-zinc-800 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-900"
                          >
                            <Link2 className="h-3.5 w-3.5" />
                            Create Read-Only Share Link
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </>
              )}

              {messages.length > 0 && (
                <button
                  type="button"
                  onClick={startNewChat}
                  className="inline-flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs text-zinc-500 transition hover:bg-zinc-100 hover:text-zinc-900 dark:hover:bg-zinc-900 dark:hover:text-zinc-100"
                >
                  <RotateCcw className="h-3 w-3" />
                  <span>New Chat</span>
                </button>
              )}
            </div>
          </div>

          {shareNotice && (
            <div className="flex items-center justify-between gap-3 rounded-xl border border-emerald-400/40 bg-emerald-50/70 px-4 py-2.5 text-xs text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-950/30 dark:text-emerald-200">
              <span className="truncate">{shareNotice}</span>
              <button type="button" onClick={() => setShareNotice(null)} className="shrink-0">
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {messages.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-4 text-center sm:py-8">
              <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-[#111113]">
                <Bot className="h-5 w-5 text-zinc-900 dark:text-zinc-100" />
              </div>
              <h1 className="text-2xl font-semibold tracking-tight text-zinc-900 sm:text-[28px] dark:text-zinc-50">
                BrokerForge AI Broker
              </h1>
              <p className="mt-2 max-w-lg text-sm leading-relaxed text-zinc-500 dark:text-zinc-400">
                Ask to discover vaulted specs, audit uploaded docs/screenshots, reference platform objects, dictate via voice, or export conversations as PDF/DOCX.
              </p>

              <div className="mt-6 grid w-full gap-3 text-left sm:mt-8 sm:grid-cols-2 sm:gap-4">
                {STARTER_PROMPTS.map((item) => (
                  <button
                    key={item.label}
                    type="button"
                    onClick={() => sendMessage({ overrideText: item.prompt })}
                    className="group rounded-2xl border border-zinc-200/90 bg-white p-4 transition hover:border-zinc-300 hover:bg-zinc-50 sm:p-5 dark:border-zinc-800/80 dark:bg-[#111113] dark:hover:border-zinc-700 dark:hover:bg-zinc-900/70"
                  >
                    <div className="flex items-center justify-between gap-3 text-[13px] font-semibold text-zinc-900 dark:text-zinc-100">
                      <span>{item.label}</span>
                      <ArrowRight className="h-4 w-4 shrink-0 text-zinc-400 transition group-hover:translate-x-0.5 group-hover:text-zinc-700 dark:group-hover:text-zinc-200" />
                    </div>
                    <p className="mt-1.5 line-clamp-1 text-xs leading-relaxed text-zinc-500 sm:mt-2 sm:line-clamp-2 dark:text-zinc-400">
                      {item.prompt}
                    </p>
                  </button>
                ))}
              </div>

              <div className="mt-6 flex flex-wrap items-center justify-center gap-4 pb-2">
                <Link
                  href="/buyer"
                  className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-200 bg-white px-4 py-2 text-xs font-medium text-zinc-700 transition hover:bg-zinc-50 dark:border-zinc-800 dark:bg-[#111113] dark:text-zinc-300 dark:hover:bg-zinc-900"
                >
                  <span>Browse 54-Idea Catalog in Deal Room</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </Link>
                <Link
                  href="/ideator"
                  className="inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-medium text-zinc-500 transition hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100"
                >
                  <span>Open Idea Vault</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </Link>
              </div>
            </div>
          ) : (
            <div className="space-y-7 pt-1">
              {messages.map((msg) => {
                const payload = (msg.payload ?? {}) as BrokerChatResponse['payload'];
                const isEditing = editingMsgId === msg.id;
                const citations =
                  (payload.citations && payload.citations.length > 0
                    ? payload.citations
                    : msg.references) ?? [];

                return (
                  <div
                    key={msg.id}
                    className={cn(
                      'group flex flex-col gap-2.5',
                      msg.role === 'user' ? 'items-end' : 'items-start'
                    )}
                  >
                    {msg.role === 'user' ? (
                      <div className="flex max-w-[88%] flex-col items-end gap-2">
                        {isEditing ? (
                          <div className="w-full min-w-[280px] sm:min-w-[440px] space-y-2.5 rounded-2xl border border-zinc-300 bg-white p-3.5 dark:border-zinc-700 dark:bg-zinc-900">
                            <textarea
                              rows={3}
                              value={editingText}
                              onChange={(e) => setEditingText(e.target.value)}
                              className="w-full resize-y rounded-xl border border-zinc-200 bg-zinc-50 p-2.5 text-sm text-zinc-900 focus:outline-none dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-100"
                            />
                            <div className="flex items-center justify-end gap-2">
                              <button
                                type="button"
                                onClick={() => setEditingMsgId(null)}
                                className="rounded-lg px-3 py-1.5 text-xs text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                              >
                                Cancel
                              </button>
                              <button
                                type="button"
                                disabled={!editingText.trim() || sending}
                                onClick={() =>
                                  sendMessage({
                                    overrideText: editingText,
                                    editFromMessageId: msg.id,
                                  })
                                }
                                className="rounded-lg bg-zinc-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-950"
                              >
                                Save &amp; Re-run
                              </button>
                            </div>
                          </div>
                        ) : (
                          <>
                            <div className="rounded-2xl bg-zinc-900 px-5 py-3 text-sm leading-relaxed text-white dark:bg-zinc-100 dark:text-zinc-950">
                              {(msg.attachments?.length > 0 || msg.references?.length > 0) && (
                                <div className="mb-2.5 flex flex-wrap gap-2">
                                  {msg.attachments.map((att) =>
                                    att.kind === 'image' && att.previewDataUrl ? (
                                      <img
                                        key={att.id}
                                        src={att.previewDataUrl}
                                        alt={att.name}
                                        className="h-16 w-16 rounded-lg border border-white/20 object-cover dark:border-zinc-900/20"
                                      />
                                    ) : (
                                      <span
                                        key={att.id}
                                        className="inline-flex items-center gap-1 rounded-lg bg-white/15 px-2 py-1 font-mono text-[11px] dark:bg-zinc-900/15"
                                      >
                                        <FileText className="h-3 w-3" />
                                        {att.name}
                                      </span>
                                    )
                                  )}
                                  {msg.references.map((ref) => (
                                    <span
                                      key={`${ref.kind}:${ref.id}`}
                                      className="inline-flex items-center gap-1 rounded-lg bg-emerald-500/20 px-2 py-1 font-mono text-[11px]"
                                    >
                                      <AtSign className="h-3 w-3" />
                                      {ref.label}
                                    </span>
                                  ))}
                                </div>
                              )}
                              <div className="whitespace-pre-wrap">{msg.content}</div>
                            </div>

                            {!sharedView && !msg.id.startsWith('tmp_') && (
                              <div className="flex items-center gap-2 font-mono text-[10px] text-zinc-400">
                                {msg.editedAt && <span>edited</span>}
                                <button
                                  type="button"
                                  onClick={() => handleCopyMessage(msg.id, msg.content)}
                                  className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-zinc-200/70 hover:text-zinc-800 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
                                >
                                  {copiedMsgId === msg.id ? (
                                    <Check className="h-3 w-3 text-emerald-500" />
                                  ) : (
                                    <Copy className="h-3 w-3" />
                                  )}
                                  <span>Copy</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingMsgId(msg.id);
                                    setEditingText(msg.content);
                                  }}
                                  className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-zinc-200/70 hover:text-zinc-800 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
                                >
                                  <Pencil className="h-3 w-3" />
                                  <span>Edit</span>
                                </button>
                              </div>
                            )}
                          </>
                        )}
                      </div>
                    ) : (
                      <div className="w-full space-y-4">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-500 dark:text-zinc-400">
                          <div className="flex items-center gap-2.5">
                            <span className="flex h-7 w-7 items-center justify-center rounded-full border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
                              <Sparkles className="h-3.5 w-3.5 text-zinc-700 dark:text-zinc-300" />
                            </span>
                            <span className="font-semibold text-zinc-900 dark:text-zinc-100">
                              AI Broker
                            </span>
                            {msg.providerUsed && (
                              <span className="font-mono text-[11px] text-zinc-400">
                                · {msg.providerUsed}
                              </span>
                            )}
                          </div>

                          {!msg.id.startsWith('tmp_') && (
                            <div className="flex items-center gap-1 text-[11px]">
                              <button
                                type="button"
                                onClick={() => handleCopyMessage(msg.id, msg.content)}
                                title="Copy message"
                                className="rounded-lg p-1.5 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-800 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
                              >
                                {copiedMsgId === msg.id ? (
                                  <Check className="h-3.5 w-3.5 text-emerald-500" />
                                ) : (
                                  <Copy className="h-3.5 w-3.5" />
                                )}
                              </button>
                              <button
                                type="button"
                                onClick={() => toggleSpeak(msg.id, msg.content)}
                                title={speakingMsgId === msg.id ? 'Stop reading' : 'Read aloud'}
                                className="rounded-lg p-1.5 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-800 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
                              >
                                {speakingMsgId === msg.id ? (
                                  <VolumeX className="h-3.5 w-3.5 text-amber-500" />
                                ) : (
                                  <Volume2 className="h-3.5 w-3.5" />
                                )}
                              </button>
                              {!sharedView && (
                                <>
                                  <button
                                    type="button"
                                    disabled={sending}
                                    onClick={() =>
                                      sendMessage({
                                        overrideText: 'regenerate',
                                        regenerateMessageId: msg.id,
                                      })
                                    }
                                    title="Regenerate response"
                                    className="rounded-lg p-1.5 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-800 disabled:opacity-40 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
                                  >
                                    <RefreshCw className="h-3.5 w-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleFeedback(msg.id, 'up')}
                                    title="Helpful"
                                    className={cn(
                                      'rounded-lg p-1.5 hover:bg-zinc-100 dark:hover:bg-zinc-800',
                                      msg.feedback === 'up'
                                        ? 'text-emerald-600'
                                        : 'text-zinc-400 hover:text-zinc-800'
                                    )}
                                  >
                                    <ThumbsUp className="h-3.5 w-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleFeedback(msg.id, 'down')}
                                    title="Not helpful"
                                    className={cn(
                                      'rounded-lg p-1.5 hover:bg-zinc-100 dark:hover:bg-zinc-800',
                                      msg.feedback === 'down'
                                        ? 'text-rose-500'
                                        : 'text-zinc-400 hover:text-zinc-800'
                                    )}
                                  >
                                    <ThumbsDown className="h-3.5 w-3.5" />
                                  </button>
                                </>
                              )}
                            </div>
                          )}
                        </div>

                        <div className="text-sm text-zinc-700 sm:pl-9 dark:text-zinc-200">
                          <MarkdownView content={msg.content} />
                        </div>

                        {/* Citations / References Used */}
                        {citations.length > 0 && (
                          <div className="flex flex-wrap items-center gap-2 sm:pl-9">
                            <span className="font-mono text-[10px] uppercase text-zinc-400">
                              Refs:
                            </span>
                            {citations.map((c, idx) => (
                              <Link
                                key={`${c.kind}:${c.id}:${idx}`}
                                href={c.href || '/'}
                                className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-2.5 py-1 text-[11px] text-zinc-600 transition hover:border-zinc-300 hover:text-zinc-900 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300"
                              >
                                <AtSign className="h-3 w-3 text-emerald-500" />
                                <span className="max-w-[200px] truncate">{c.label}</span>
                              </Link>
                            ))}
                          </div>
                        )}

                        {/* Inline Action Cards */}
                        <div className="space-y-4 sm:pl-9">
                          {payload.teasers && payload.teasers.length > 0 && (
                            <div className="space-y-4">
                              {payload.teasers.map((teaser: BlindIdeaTeaser) => {
                                const unlocked = unlockedByIdeaId[teaser.ideaId];
                                return (
                                  <div
                                    key={teaser.ideaId}
                                    className="space-y-4 rounded-2xl border border-zinc-200/90 bg-white p-5 sm:p-6 dark:border-zinc-800/80 dark:bg-[#111113]"
                                  >
                                    <div className="flex flex-wrap items-center justify-between gap-3">
                                      <div className="flex items-center gap-2">
                                        <Badge tone="slate">{teaser.domain.toUpperCase()}</Badge>
                                        {!unlocked ? (
                                          <Badge tone="amber">
                                            <Lock className="h-3 w-3" />
                                            REDACTED
                                          </Badge>
                                        ) : (
                                          <Badge tone="emerald">
                                            <Unlock className="h-3 w-3" />
                                            UNLOCKED
                                          </Badge>
                                        )}
                                      </div>
                                      <span className="font-mono text-xs font-semibold text-emerald-600 dark:text-emerald-400">
                                        {teaser.fitScore.toFixed(0)}% fit
                                      </span>
                                    </div>

                                    <p className="text-[13px] leading-relaxed text-zinc-600 dark:text-zinc-300">
                                      {unlocked ? unlocked.idea.fullDescription : teaser.redactedTeaser}
                                    </p>

                                    <div className="grid gap-4 sm:grid-cols-3">
                                      <ScoreBar label="Novelty" score={teaser.noveltyScore} />
                                      <ScoreBar label="Feasibility" score={teaser.feasibilityScore} />
                                      <ScoreBar
                                        label="Uniqueness"
                                        score={teaser.semanticUniquenessScore}
                                      />
                                    </div>

                                    <div className="flex flex-wrap items-center justify-between gap-4 border-t border-zinc-200/80 pt-4 dark:border-zinc-800/80">
                                      <span className="font-mono text-xs text-zinc-500">
                                        Raw IP ${teaser.estimatedRawPriceUsd.toLocaleString()} · Build ~$
                                        {teaser.estimatedBuildBudgetUsd.toLocaleString()}
                                      </span>

                                      {!sharedView && (!unlocked ? (
                                        <button
                                          type="button"
                                          disabled={busyActionId === `unlock:${teaser.ideaId}`}
                                          onClick={() =>
                                            handleUnlockInChat(
                                              teaser,
                                              payload.desiredAsset ?? 'polished_product',
                                              payload.budgetUsd ?? 2800
                                            )
                                          }
                                          className="inline-flex items-center gap-2 rounded-xl bg-zinc-900 px-4 py-2 text-xs font-medium text-white transition hover:bg-zinc-800 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-950 dark:hover:bg-white"
                                        >
                                          <Unlock className="h-3.5 w-3.5" />
                                          <span>
                                            {busyActionId === `unlock:${teaser.ideaId}`
                                              ? 'Unlocking...'
                                              : `Unlock (${teaser.unlockCostCredits} Cr)`}
                                          </span>
                                        </button>
                                      ) : (
                                        <div className="flex flex-wrap items-center gap-3">
                                          {unlocked.projectId &&
                                            unlocked.desiredAsset !== 'raw_idea' &&
                                            !unlocked.commissioned &&
                                            !unlocked.settled && (
                                              <button
                                                type="button"
                                                disabled={
                                                  busyActionId === `commission:${unlocked.projectId}`
                                                }
                                                onClick={() =>
                                                  handleCommissionInChat(
                                                    teaser.ideaId,
                                                    unlocked.projectId!
                                                  )
                                                }
                                                className="inline-flex items-center gap-2 rounded-xl bg-zinc-900 px-4 py-2 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-950"
                                              >
                                                <Play className="h-3.5 w-3.5" />
                                                <span>
                                                  {busyActionId === `commission:${unlocked.projectId}`
                                                    ? 'Decomposing...'
                                                    : 'Commission Build'}
                                                </span>
                                              </button>
                                            )}
                                          {unlocked.projectId &&
                                            unlocked.desiredAsset === 'raw_idea' &&
                                            !unlocked.settled && (
                                              <button
                                                type="button"
                                                disabled={
                                                  busyActionId === `settle:${unlocked.projectId}`
                                                }
                                                onClick={() =>
                                                  handleSettleInChat(
                                                    teaser.ideaId,
                                                    unlocked.projectId!
                                                  )
                                                }
                                                className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
                                              >
                                                <Coins className="h-3.5 w-3.5" />
                                                <span>
                                                  {busyActionId === `settle:${unlocked.projectId}`
                                                    ? 'Settling...'
                                                    : 'Settle Raw Idea & Mint NFT'}
                                                </span>
                                              </button>
                                            )}
                                          {unlocked.projectId &&
                                            unlocked.commissioned &&
                                            !unlocked.settled && (
                                              <Badge tone="amber">
                                                Commissioned · Dispatch Workers &amp; Jury
                                              </Badge>
                                            )}
                                          {unlocked.settled && (
                                            <Badge tone="emerald">
                                              Settled · Token #
                                              {unlocked.settled.onChainTokenId ?? 'offchain'}
                                            </Badge>
                                          )}
                                          <Link
                                            href="/buyer"
                                            className="text-xs font-medium text-zinc-600 underline hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100"
                                          >
                                            Deal Room →
                                          </Link>
                                        </div>
                                      ))}
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          )}

                          {payload.benchmark && (
                            <BenchmarkInlineCard benchmark={payload.benchmark} />
                          )}

                          {payload.audit && (
                            <IdeaAuditInlineCard
                              audit={payload.audit}
                              draft={payload.draftIdea}
                              savedIdea={savedIdeaMap[msg.id]}
                              busy={busyActionId === `save:${msg.id}`}
                              onSave={() =>
                                payload.draftIdea &&
                                handleSaveAuditedIdea(msg.id, payload.draftIdea)
                              }
                            />
                          )}

                          {payload.tasks && (
                            <WorkerInlineCards
                              tasks={payload.tasks}
                              ossTickets={payload.ossTickets ?? []}
                              actorLevel={payload.actorLevel ?? 'L1'}
                              unlockedPaidTasks={Boolean(payload.unlockedPaidTasks)}
                              claimedTaskIds={claimedTaskIds}
                              busyActionId={busyActionId}
                              onClaim={handleClaimTaskInChat}
                            />
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}

              {sending && (
                <div className="flex items-center justify-between gap-4 sm:pl-9">
                  <LoadingInline label="AI Broker is analyzing files, references & vault..." />
                  <button
                    type="button"
                    onClick={stopGeneration}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-300 bg-white px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
                  >
                    <Square className="h-3 w-3 fill-current" />
                    <span>Stop</span>
                  </button>
                </div>
              )}
              <div ref={endRef} />
            </div>
          )}
        </div>

        {/* Bottom Rich Composer */}
        {!sharedView && (
          <div className="sticky bottom-[57px] z-20 -mx-2 bg-[var(--bg-canvas)] px-2 pb-4 pt-3 md:bottom-0 md:pb-6 md:pt-4">
            {error && (
              <div className="mb-3">
                <ErrorBanner error={error} />
              </div>
            )}
            {voiceStatus && (
              <div className="mb-2 rounded-xl border border-amber-300/60 bg-amber-50/70 px-3.5 py-2 text-xs text-amber-800 dark:border-amber-500/30 dark:bg-amber-950/30 dark:text-amber-200">
                {voiceStatus}
              </div>
            )}

            {/* Reference Picker Popover */}
            {refPickerOpen && (
              <div className="mb-3 rounded-2xl border border-zinc-200 bg-white p-3.5 shadow-lg dark:border-zinc-800 dark:bg-zinc-950">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                    Reference Platform Entities (@)
                  </span>
                  <button
                    type="button"
                    onClick={() => setRefPickerOpen(false)}
                    className="text-zinc-400 hover:text-zinc-700"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
                <input
                  type="text"
                  value={refSearch}
                  onChange={(e) => setRefSearch(e.target.value)}
                  placeholder="Search vault ideas, projects, tasks, OSS tickets..."
                  className="mb-2.5 w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-1.5 text-xs dark:border-zinc-800 dark:bg-zinc-900"
                />
                <div className="max-h-48 space-y-1 overflow-y-auto">
                  {refsLoading ? (
                    <div className="py-3 text-center text-xs text-zinc-400">Searching...</div>
                  ) : availableRefs.length === 0 ? (
                    <div className="py-3 text-center text-xs text-zinc-400">No matches</div>
                  ) : (
                    availableRefs.map((ref) => {
                      const alreadySelected = draftReferences.some(
                        (r) => r.kind === ref.kind && r.id === ref.id
                      );
                      return (
                        <button
                          key={`${ref.kind}:${ref.id}`}
                          type="button"
                          onClick={() => {
                            if (!alreadySelected) {
                              setDraftReferences((prev) => [...prev, ref].slice(0, 8));
                            }
                            setRefPickerOpen(false);
                          }}
                          className="flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left text-xs hover:bg-zinc-100 dark:hover:bg-zinc-900"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="truncate font-medium text-zinc-900 dark:text-zinc-100">
                              {ref.label}
                            </div>
                            {ref.sublabel && (
                              <div className="truncate font-mono text-[10px] text-zinc-400">
                                {ref.sublabel}
                              </div>
                            )}
                          </div>
                          <Badge tone={alreadySelected ? 'emerald' : 'slate'}>
                            {ref.kind.toUpperCase()}
                          </Badge>
                        </button>
                      );
                    })
                  )}
                </div>
              </div>
            )}

            <form
              onSubmit={(e) => {
                e.preventDefault();
                sendMessage();
              }}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                handleFilesSelected(e.dataTransfer.files);
              }}
              className="rounded-2xl border border-zinc-200/90 bg-white p-3.5 shadow-sm transition focus-within:border-zinc-400 dark:border-zinc-800 dark:bg-[#111113] dark:focus-within:border-zinc-600"
            >
              {/* Attached Files, Images & Reference Chips */}
              {(draftAttachments.length > 0 || draftReferences.length > 0) && (
                <div className="mb-2.5 flex flex-wrap gap-2 px-1">
                  {draftAttachments.map((att) => (
                    <div
                      key={att.id}
                      className="inline-flex items-center gap-2 rounded-xl border border-zinc-200 bg-zinc-50 px-2.5 py-1.5 text-xs dark:border-zinc-800 dark:bg-zinc-900"
                    >
                      {att.isImage && att.previewUrl ? (
                        <img
                          src={att.previewUrl}
                          alt={att.name}
                          className="h-5 w-5 rounded object-cover"
                        />
                      ) : att.isImage ? (
                        <ImageIcon className="h-3.5 w-3.5 text-blue-500" />
                      ) : (
                        <FileText className="h-3.5 w-3.5 text-emerald-500" />
                      )}
                      <span className="max-w-[160px] truncate font-mono text-[11px]">
                        {att.name}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setDraftAttachments((prev) => prev.filter((x) => x.id !== att.id))
                        }
                        aria-label={`Remove ${att.name}`}
                        className="text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-200"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                  ))}
                  {draftReferences.map((ref) => (
                    <div
                      key={`${ref.kind}:${ref.id}`}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1.5 text-xs text-emerald-800 dark:text-emerald-200"
                    >
                      <AtSign className="h-3 w-3" />
                      <span className="max-w-[180px] truncate font-mono text-[11px]">
                        {ref.label}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setDraftReferences((prev) =>
                            prev.filter((r) => !(r.kind === ref.kind && r.id === ref.id))
                          )
                        }
                        aria-label={`Remove reference ${ref.label}`}
                        className="hover:opacity-70"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                  ))}
                </div>
              )}

              <textarea
                rows={2}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onPaste={handlePaste}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    sendMessage();
                  }
                }}
                placeholder="Ask AI Broker, paste/drop images or PDF/DOCX/code files, use @ Reference, or click Mic..."
                className="w-full resize-none bg-transparent px-2 py-1 text-sm leading-relaxed text-zinc-900 placeholder:text-zinc-400 focus:outline-none dark:text-zinc-100"
              />

              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept="image/*,.pdf,.docx,.txt,.md,.markdown,.json,.csv,.ts,.tsx,.js,.py,.rs,.go,.sol,.sql,.yaml,.yml,.diff,.patch"
                onChange={(e) => {
                  handleFilesSelected(e.target.files);
                  e.target.value = '';
                }}
                className="hidden"
              />

              <div className="mt-2 flex flex-wrap items-center justify-between gap-2 px-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    title="Upload files & images (PDF, DOCX, code, PNG/JPG)"
                    className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-200 bg-zinc-50 px-2.5 py-1.5 text-xs text-zinc-700 transition hover:bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
                  >
                    <Paperclip className="h-3.5 w-3.5" />
                    <span className="hidden sm:inline">Upload</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setRefPickerOpen((v) => !v)}
                    title="Reference vault ideas, projects, or tasks"
                    className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-200 bg-zinc-50 px-2.5 py-1.5 text-xs text-zinc-700 transition hover:bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
                  >
                    <AtSign className="h-3.5 w-3.5" />
                    <span className="hidden sm:inline">Reference</span>
                  </button>

                  <button
                    type="button"
                    onClick={toggleVoiceInput}
                    title={listening ? 'Stop voice input' : 'Voice to text'}
                    className={cn(
                      'inline-flex items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-xs transition',
                      listening
                        ? 'border-rose-500 bg-rose-500/10 text-rose-600 dark:text-rose-400'
                        : 'border-zinc-200 bg-zinc-50 text-zinc-700 hover:bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800'
                    )}
                  >
                    {listening ? (
                      <>
                        <MicOff className="h-3.5 w-3.5 animate-pulse" />
                        <span>Listening...</span>
                      </>
                    ) : (
                      <>
                        <Mic className="h-3.5 w-3.5" />
                        <span className="hidden sm:inline">Voice</span>
                      </>
                    )}
                  </button>

                  <span className="ml-1 hidden truncate font-mono text-[11px] text-zinc-400 md:inline">
                    {activeActor ? `${activeActor.displayName} (${activeActor.level})` : 'BrokerForge AI'}
                  </span>
                </div>

                {sending ? (
                  <button
                    type="button"
                    onClick={stopGeneration}
                    aria-label="Stop generation"
                    className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-rose-600 text-white transition hover:bg-rose-500"
                  >
                    <Square className="h-3.5 w-3.5 fill-current" />
                  </button>
                ) : (
                  <button
                    type="submit"
                    disabled={!input.trim() && draftAttachments.length === 0}
                    aria-label="Send message"
                    className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-zinc-900 text-white transition hover:bg-zinc-800 disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-950 dark:hover:bg-white"
                  >
                    <ArrowUp className="h-4 w-4" />
                  </button>
                )}
              </div>
            </form>
          </div>
        )}
      </div>
    </div>
  );
}

function BenchmarkInlineCard({ benchmark }: { benchmark: ComparisonBenchmark }) {
  const rows = [benchmark.brokerforge, benchmark.upwork, benchmark.cursorSolo];
  return (
    <div className="overflow-x-auto rounded-2xl border border-zinc-200/90 bg-white dark:border-zinc-800/80 dark:bg-[#111113]">
      <table className="w-full text-left text-xs">
        <thead>
          <tr className="border-b border-zinc-200/80 font-mono text-[11px] uppercase text-zinc-500 dark:border-zinc-800/80">
            <th className="px-5 py-3.5">Platform</th>
            <th className="px-4 py-3.5">Cost</th>
            <th className="px-4 py-3.5">Timeline</th>
            <th className="px-4 py-3.5">Buyer Hrs</th>
            <th className="px-4 py-3.5">QA</th>
            <th className="px-5 py-3.5">GTM + IP</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-zinc-200/80 dark:divide-zinc-800/80">
          {rows.map((r) => {
            const isBf = r.platform === 'brokerforge';
            return (
              <tr key={r.platform} className={isBf ? 'bg-zinc-50/70 dark:bg-zinc-900/50' : ''}>
                <td className="px-5 py-4 font-medium text-zinc-900 dark:text-zinc-100">
                  <div className="flex flex-wrap items-center gap-2">
                    <span>{r.label}</span>
                    {isBf && (
                      <span className="rounded-md bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] font-semibold text-emerald-600 dark:text-emerald-400">
                        BEST FIT
                      </span>
                    )}
                  </div>
                </td>
                <td className="px-4 py-4 font-mono tabular-nums">
                  ${r.estimatedTotalUsd.toLocaleString()}
                </td>
                <td className="px-4 py-4 font-mono tabular-nums">{r.estimatedTimelineDays}d</td>
                <td className="px-4 py-4 font-mono tabular-nums">{r.buyerManagementHours}h</td>
                <td className="px-4 py-4 font-mono tabular-nums">{r.independentQaScore}/100</td>
                <td className="px-5 py-4 font-mono">
                  {r.includesAnalyticsAndGtm && r.includesIpProvenance ? 'Included' : 'Partial'}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function IdeaAuditInlineCard({
  audit,
  draft,
  savedIdea,
  busy,
  onSave,
}: {
  audit: IdeaAuditResult;
  draft?: BrokerChatResponse['payload']['draftIdea'];
  savedIdea?: VaultIdea;
  busy: boolean;
  onSave: () => void;
}) {
  return (
    <div className="space-y-5 rounded-2xl border border-zinc-200/90 bg-white p-5 sm:p-6 dark:border-zinc-800/80 dark:bg-[#111113]">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Badge tone={audit.antiSpamPassed && audit.qualifiesForInstantBounty ? 'emerald' : 'rose'}>
          {audit.antiSpamPassed && audit.qualifiesForInstantBounty
            ? `QUALIFIES · +${audit.conditionalBountyCredits} Cr`
            : 'AUDIT FLAGGED'}
        </Badge>
        <span className="font-mono text-xs text-zinc-500">
          Est. IP ${audit.rawIdeaValuationUsd.toLocaleString()} · Build ~$
          {audit.suggestedBuildBudgetUsd.toLocaleString()}
        </span>
      </div>
      <div className="grid gap-4 sm:grid-cols-3">
        <ScoreBar label="Novelty" score={audit.noveltyScore} />
        <ScoreBar label="Feasibility" score={audit.feasibilityScore} />
        <ScoreBar label="Uniqueness" score={audit.semanticUniquenessScore} />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-4 border-t border-zinc-200/80 pt-4 dark:border-zinc-800/80">
        {savedIdea ? (
          <div className="flex flex-wrap items-center gap-2.5 text-xs text-emerald-600 dark:text-emerald-400">
            <ShieldCheck className="h-4 w-4" />
            <span>Vaulted ({savedIdea.bountyStatus})</span>
            <HashPill value={savedIdea.priorityHash} />
          </div>
        ) : draft ? (
          <button
            type="button"
            disabled={busy}
            onClick={onSave}
            className="rounded-xl bg-zinc-900 px-4 py-2 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-950"
          >
            {busy ? 'Locking in Vault...' : 'Save to Vault & Claim Bounty'}
          </button>
        ) : null}
        <Link
          href="/ideator"
          className="text-xs font-medium text-zinc-500 underline hover:text-zinc-900 dark:hover:text-zinc-100"
        >
          Open Vault →
        </Link>
      </div>
    </div>
  );
}

function WorkerInlineCards({
  tasks,
  ossTickets,
  actorLevel,
  unlockedPaidTasks,
  claimedTaskIds,
  busyActionId,
  onClaim,
}: {
  tasks: CleanRoomTaskPacket[];
  ossTickets: OssTicket[];
  actorLevel: string;
  unlockedPaidTasks: boolean;
  claimedTaskIds: Record<string, boolean>;
  busyActionId: string | null;
  onClaim: (taskId: string) => void;
}) {
  return (
    <div className="space-y-4">
      {!unlockedPaidTasks && ossTickets.length > 0 && (
        <div className="space-y-3 rounded-2xl border border-amber-300/60 bg-amber-50/50 p-5 text-xs dark:border-amber-500/30 dark:bg-amber-950/20">
          <div className="font-semibold text-amber-900 dark:text-amber-200">
            Level {actorLevel} Proving Ground — {ossTickets.length} Open OSS Tickets
          </div>
          <div className="space-y-2">
            {ossTickets.map((t) => (
              <div
                key={t.id}
                className="flex items-center justify-between gap-4 text-zinc-700 dark:text-zinc-300"
              >
                <span className="truncate">{t.title}</span>
                <span className="shrink-0 font-mono text-[11px]">+{t.xpReward} XP</span>
              </div>
            ))}
          </div>
          <Link
            href="/jury"
            className="inline-flex items-center gap-1.5 pt-1 font-medium text-amber-800 underline dark:text-amber-300"
          >
            <span>Open L1 Jury &amp; OSS Arena</span>
            <ArrowRight className="h-3.5 w-3.5" />
          </Link>
        </div>
      )}

      {tasks.map((t) => (
        <div
          key={t.id}
          className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-zinc-200/90 bg-white p-5 dark:border-zinc-800/80 dark:bg-[#111113]"
        >
          <div className="min-w-0 flex-1 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone="slate">{t.taskKind.toUpperCase()}</Badge>
              <Badge tone="emerald">{t.requiredLevel}</Badge>
              <span className="font-mono text-xs font-semibold text-emerald-600 dark:text-emerald-400">
                ${t.bountyUsdc} USDC
              </span>
            </div>
            <div className="text-[13px] font-medium text-zinc-900 dark:text-zinc-100">{t.title}</div>
          </div>

          {claimedTaskIds[t.id] ? (
            <Badge tone="emerald">
              <Check className="h-3 w-3" />
              Claimed
            </Badge>
          ) : unlockedPaidTasks ? (
            <button
              type="button"
              disabled={busyActionId === `claim:${t.id}`}
              onClick={() => onClaim(t.id)}
              className="inline-flex items-center gap-2 rounded-xl bg-zinc-900 px-4 py-2 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-950"
            >
              <Cpu className="h-3.5 w-3.5" />
              <span>{busyActionId === `claim:${t.id}` ? 'Claiming...' : 'Claim'}</span>
            </button>
          ) : (
            <Badge tone="amber">Requires L2+</Badge>
          )}
        </div>
      ))}
    </div>
  );
}

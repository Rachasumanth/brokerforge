import type {
  ActorKind,
  ActorPublic,
  ActorRole,
  BlindIdeaTeaser,
  BrokerChat,
  BrokerChatMessage,
  ChatReference,
  ComparisonBenchmark,
  CleanRoomTaskPacket,
  CreditsLedgerEntry,
  DesiredAssetType,
  FungibleTask,
  IdeaAuditResult,
  JuryConsensus,
  JuryStructuredComments,
  JuryVote,
  OssRepository,
  OssTicket,
  Project,
  ProvenanceCertificate,
  TaskKind,
  TaskSubmission,
  VaultIdea,
  WorkerSpecialty,
} from '@brokerforge/shared';

export const API_BASE_URL =
  process.env.NEXT_PUBLIC_API_URL?.replace(/\/$/, '') || 'http://localhost:4000';

export function getApiBaseUrl(): string {
  const configured = process.env.NEXT_PUBLIC_API_URL?.replace(/\/$/, '');
  if (configured) return configured;
  if (typeof window !== 'undefined') {
    const { hostname, port, origin } = window.location;
    if ((hostname !== 'localhost' && hostname !== '127.0.0.1') || (port && port !== '3000')) {
      return origin;
    }
  }
  return 'http://localhost:4000';
}

export class ApiError extends Error {
  status: number;
  details?: unknown;

  constructor(message: string, status: number, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.details = details;
  }
}

export interface AuthContext {
  actorId?: string | null;
  apiKey?: string | null;
}

async function request<T>(
  path: string,
  options: RequestInit & { auth?: AuthContext } = {}
): Promise<T> {
  const { auth, headers, ...rest } = options;
  const reqHeaders = new Headers(headers);

  if (!reqHeaders.has('Content-Type') && rest.body !== undefined) {
    reqHeaders.set('Content-Type', 'application/json');
  }
  if (auth?.apiKey) {
    reqHeaders.set('x-api-key', auth.apiKey);
  } else if (auth?.actorId) {
    reqHeaders.set('x-actor-id', auth.actorId);
  }

  const apiBase = getApiBaseUrl();
  let res: Response;
  try {
    res = await fetch(`${apiBase}${path}`, {
      ...rest,
      headers: reqHeaders,
      cache: 'no-store',
    });
  } catch (err) {
    throw new ApiError(
      `API unreachable at ${apiBase}: ${err instanceof Error ? err.message : 'Network error'}`,
      0
    );
  }

  const contentType = res.headers.get('content-type') || '';
  const body = contentType.includes('application/json')
    ? await res.json().catch(() => null)
    : await res.text().catch(() => null);

  if (!res.ok) {
    const msg =
      (body && typeof body === 'object' && ('error' in body || 'message' in body)
        ? String((body as { error?: string; message?: string }).error || (body as { message?: string }).message)
        : typeof body === 'string' && body
          ? body
          : `Request failed with status ${res.status}`);
    throw new ApiError(msg, res.status, body);
  }

  return body as T;
}

async function requestBlob(
  path: string,
  options: RequestInit & { auth?: AuthContext } = {}
): Promise<{ blob: Blob; filename: string }> {
  const { auth, headers, ...rest } = options;
  const reqHeaders = new Headers(headers);
  if (!reqHeaders.has('Content-Type') && rest.body !== undefined) {
    reqHeaders.set('Content-Type', 'application/json');
  }
  if (auth?.apiKey) {
    reqHeaders.set('x-api-key', auth.apiKey);
  } else if (auth?.actorId) {
    reqHeaders.set('x-actor-id', auth.actorId);
  }
  const apiBase = getApiBaseUrl();
  const res = await fetch(`${apiBase}${path}`, {
    ...rest,
    headers: reqHeaders,
    cache: 'no-store',
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new ApiError(text || `Download failed (${res.status})`, res.status);
  }
  const disp = res.headers.get('content-disposition') || '';
  const match = disp.match(/filename="?([^"]+)"?/i);
  const filename = match?.[1] || 'download';
  const blob = await res.blob();
  return { blob, filename };
}

export interface HealthResponse {
  ok: boolean;
  service?: string;
  timestamp?: string;
  postgres?: { ok: boolean; latencyMs?: number; error?: string };
  llm?: {
    healthyRemoteProviders?: number;
    fallbackAvailable?: boolean;
    providers?: Array<Record<string, unknown>>;
  };
  evm?: {
    enabled?: boolean;
    connected?: boolean;
    rail?: string;
    network?: string;
    chainId?: number;
    rpcUrl?: string;
    contracts?: Record<string, string>;
  };
}

export interface BuyerCreditsResponse {
  actorId: string;
  balanceCredits: number;
  balanceUsdc: number;
  entries: CreditsLedgerEntry[];
}

export interface DiscoverResponse {
  discoverySummary: string;
  recommendedAsset: DesiredAssetType;
  matches: BlindIdeaTeaser[];
  providerUsed: string;
  creditsSpent?: number;
  remainingCredits?: number;
}

export interface UnlockAndProjectResponse {
  idea: VaultIdea;
  project?: Project;
  creditsSpent: number;
  remainingCredits: number;
  blindMatchLock: boolean;
}

export interface ProjectDetailResponse {
  project: Project;
  idea: VaultIdea | null;
  tasks: FungibleTask[];
  submissions: TaskSubmission[];
  provenance: ProvenanceCertificate | null;
}

export interface CommissionProjectResponse {
  project: Project;
  tasks: CleanRoomTaskPacket[];
  submissions?: TaskSubmission[];
  aiExecutedTaskIds?: string[];
  routingNotes: string;
  providerUsed: string;
}

export interface SettleProjectResponse {
  project: Project;
  provenance: ProvenanceCertificate;
  rail: string;
  lockTxHash: string;
  releaseTxHash: string;
  mintTxHash: string;
  onChainTokenId: string | null;
  contractAddresses?: Record<string, string> | null;
  splits: Array<{
    actorId?: string;
    walletAddress?: string;
    role: string;
    amountUsdc: number;
    bps?: number;
  }>;
}

export interface SubmitIdeaResponse {
  idea: VaultIdea;
  audit: IdeaAuditResult;
  bountyEntry?: CreditsLedgerEntry | null;
}

export interface JuryQueueItem {
  submission: TaskSubmission;
  task: CleanRoomTaskPacket;
  votes: JuryVote[];
  consensus: JuryConsensus | null;
}

export interface JuryQueueResponse {
  items?: JuryQueueItem[];
  submissions?: TaskSubmission[];
  tasksById?: Record<string, CleanRoomTaskPacket>;
  votesBySubmission?: Record<string, JuryVote[]>;
  consensusBySubmission?: Record<string, JuryConsensus>;
}

export interface CastJuryVoteResponse {
  vote: JuryVote;
  consensus: JuryConsensus | null;
  synthesis?: JuryConsensus | null;
  quorumReached?: boolean;
  quorumRequired?: number;
  juror?: ActorPublic;
  task?: CleanRoomTaskPacket;
  autoRevisedSubmission?: TaskSubmission | null;
}

export interface OssTicketsResponse {
  repositories: OssRepository[];
  tickets: OssTicket[];
}

export interface SandboxVerificationResponse {
  runId: string;
  passed: boolean;
  exitCode: number;
  durationMs: number;
  logs: string[];
  summary: string;
  testResults: Record<string, unknown>;
}

export interface BrokerSummaryResponse {
  vaultIdeasCount: number;
  openTasksCount: number;
  juryQueueCount: number;
  ossOpenCount: number;
  activeProjectsCount: number;
  balanceCredits: number;
  balanceUsdc: number;
  evmConnected: boolean;
  chainId: number | null;
}

export interface IncomingChatAttachment {
  name: string;
  mimeType: string;
  sizeBytes?: number;
  dataBase64?: string;
  textContent?: string;
}

export interface BrokerChatResponse {
  chatId: string;
  userMessageId: string;
  assistantMessageId: string;
  chat: BrokerChat;
  messages: BrokerChatMessage[];
  reply: string;
  intent:
    | 'discover_ideas'
    | 'compare_benchmark'
    | 'audit_idea'
    | 'worker_queue'
    | 'general_qa';
  providerUsed: string;
  payload: {
    teasers?: BlindIdeaTeaser[];
    desiredAsset?: DesiredAssetType;
    budgetUsd?: number;
    domain?: string;
    benchmark?: ComparisonBenchmark;
    audit?: IdeaAuditResult;
    draftIdea?: {
      title: string;
      problemStatement: string;
      fullDescription: string;
      domain: string;
      targetAudience: string;
      techHints: string[];
    };
    actorLevel?: string;
    actorXp?: number;
    unlockedPaidTasks?: boolean;
    tasks?: CleanRoomTaskPacket[];
    ossTickets?: OssTicket[];
    juryQueueCount?: number;
    citations?: ChatReference[];
    stats?: {
      vaultIdeasCount: number;
      openTasksCount: number;
      juryQueueCount: number;
      evmConnected: boolean;
      chainId: number | null;
    };
  };
}

export interface BuyerCatalogResponse {
  domains: Array<{ domain: string; count: number }>;
  totalCount: number;
  totalCatalogCount: number;
  limit: number;
  offset: number;
  teasers: BlindIdeaTeaser[];
}

export const api = {
  // Health, Broker Chat & Benchmark
  getHealth: () => request<HealthResponse>('/health'),

  getBrokerSummary: (auth?: AuthContext) =>
    request<BrokerSummaryResponse>('/api/broker/summary', { auth }),

  listBrokerChats: (searchQuery?: string, auth?: AuthContext) => {
    const qs = searchQuery?.trim() ? `?q=${encodeURIComponent(searchQuery.trim())}` : '';
    return request<{ chats: BrokerChat[]; actorId: string }>(`/api/broker/chats${qs}`, { auth });
  },

  createBrokerChat: (title?: string, auth?: AuthContext) =>
    request<{ chat: BrokerChat; messages: BrokerChatMessage[] }>('/api/broker/chats', {
      method: 'POST',
      body: JSON.stringify({ title }),
      auth,
    }),

  getBrokerChat: (chatId: string, auth?: AuthContext) =>
    request<{ chat: BrokerChat; messages: BrokerChatMessage[] }>(`/api/broker/chats/${chatId}`, {
      auth,
    }),

  updateBrokerChat: (
    chatId: string,
    patch: { title?: string; pinned?: boolean; enableShare?: boolean },
    auth?: AuthContext
  ) =>
    request<{ chat: BrokerChat }>(`/api/broker/chats/${chatId}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
      auth,
    }),

  deleteBrokerChat: (chatId: string, auth?: AuthContext) =>
    request<{ deleted: boolean; chatId: string }>(`/api/broker/chats/${chatId}`, {
      method: 'DELETE',
      auth,
    }),

  getSharedBrokerChat: (shareToken: string) =>
    request<{ chat: BrokerChat; ownerDisplayName: string; messages: BrokerChatMessage[] }>(
      `/api/broker/share/${encodeURIComponent(shareToken)}`
    ),

  setChatMessageFeedback: (
    messageId: string,
    feedback: 'up' | 'down' | null,
    auth?: AuthContext
  ) =>
    request<{ message: BrokerChatMessage }>(`/api/broker/messages/${messageId}/feedback`, {
      method: 'POST',
      body: JSON.stringify({ feedback }),
      auth,
    }),

  exportBrokerChat: (
    chatId: string,
    format: 'pdf' | 'docx' | 'md',
    auth?: AuthContext
  ) =>
    requestBlob(`/api/broker/chats/${chatId}/export?format=${format}`, {
      method: 'GET',
      auth,
    }),

  listBrokerReferences: (searchQuery?: string, auth?: AuthContext) => {
    const qs = searchQuery?.trim() ? `?q=${encodeURIComponent(searchQuery.trim())}` : '';
    return request<{ references: ChatReference[] }>(`/api/broker/references${qs}`, { auth });
  },

  chatWithBroker: (
    payload: {
      chatId?: string;
      editFromMessageId?: string;
      regenerateMessageId?: string;
      message: string;
      history?: Array<{ role: 'user' | 'assistant'; content: string }>;
      attachments?: IncomingChatAttachment[];
      references?: ChatReference[];
      desiredAsset?: DesiredAssetType;
      budgetUsd?: number;
      domain?: string;
    },
    auth?: AuthContext,
    signal?: AbortSignal
  ) =>
    request<BrokerChatResponse>('/api/broker/chat', {
      method: 'POST',
      body: JSON.stringify(payload),
      auth,
      signal,
    }),

  compareBenchmark: (payload: {
    budgetUsd: number;
    domain: string;
    productTier: 'mvp' | 'growth' | 'enterprise';
  }) =>
    request<ComparisonBenchmark>('/api/benchmark/compare', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // Actors & Keys
  listActors: () =>
    request<{ actors: ActorPublic[] } | ActorPublic[]>('/api/actors').then((res) =>
      Array.isArray(res) ? res : res.actors
    ),

  getActor: (actorId: string) =>
    request<{ actor: ActorPublic } | ActorPublic>(`/api/actors/${actorId}`).then((res) =>
      'actor' in res ? res.actor : res
    ),

  getActorLedger: (actorId: string, auth?: AuthContext) =>
    request<{
      actorId: string;
      balanceCredits: number;
      balanceUsdc: number;
      entries: CreditsLedgerEntry[];
    }>(`/api/actors/${actorId}/ledger`, { auth }),

  registerActor: (payload: {
    handle: string;
    displayName: string;
    actorKind: ActorKind;
    roles: ActorRole[];
    specialty?: WorkerSpecialty | null;
    walletAddress?: string | null;
  }) =>
    request<{ actor: ActorPublic; apiKey: string }>('/api/actors/register', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  rotateActorApiKey: (actorId: string, auth?: AuthContext) =>
    request<{ actor: ActorPublic; apiKey: string }>(`/api/actors/${actorId}/api-key`, {
      method: 'POST',
      auth,
    }),

  loginActor: (payload: { apiKey?: string; actorId?: string; handle?: string }) =>
    request<{ actor: ActorPublic; token: string }>('/api/actors/login', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // Buyer Deal Room
  getBuyerCredits: (auth: AuthContext) =>
    request<BuyerCreditsResponse>('/api/buyer/credits', { auth }),

  topupBuyerCredits: (
    payload: { actorId: string; usdcAmount?: number; creditsAmount?: number; planName?: string },
    auth?: AuthContext
  ) =>
    request<{
      entry: CreditsLedgerEntry;
      usdcDebitEntry?: CreditsLedgerEntry;
      balanceCredits: number;
      balanceUsdc: number;
    }>('/api/buyer/credits/topup', {
      method: 'POST',
      body: JSON.stringify(payload),
      auth,
    }),

  claimLocalUsdcFaucet: (
    payload: { actorId: string; amountUsdc: number },
    auth?: AuthContext
  ) =>
    request<{
      entry: CreditsLedgerEntry;
      txHash: string;
      balanceUsdc: number;
      balanceCredits: number;
    }>('/api/buyer/usdc/faucet', {
      method: 'POST',
      body: JSON.stringify(payload),
      auth,
    }),

  getBuyerCatalog: (
    params: { domain?: string; q?: string; maxCredits?: number; limit?: number; offset?: number } = {},
    auth?: AuthContext
  ) => {
    const qs = new URLSearchParams();
    if (params.domain) qs.set('domain', params.domain);
    if (params.q) qs.set('q', params.q);
    if (params.maxCredits !== undefined) qs.set('maxCredits', String(params.maxCredits));
    if (params.limit !== undefined) qs.set('limit', String(params.limit));
    if (params.offset !== undefined) qs.set('offset', String(params.offset));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<BuyerCatalogResponse>(`/api/buyer/catalog${suffix}`, { auth });
  },

  discoverIdeas: (
    payload: {
      buyerId?: string;
      goal: string;
      budgetUsd: number;
      timelineDays: number;
      domain: string;
      desiredAsset: DesiredAssetType;
      limit?: number;
    },
    auth?: AuthContext
  ) =>
    request<DiscoverResponse>('/api/buyer/discover', {
      method: 'POST',
      body: JSON.stringify(payload),
      auth,
    }),

  unlockIdea: (
    payload: {
      buyerId: string;
      ideaId: string;
      exclusiveLock?: boolean;
      desiredAsset?: DesiredAssetType;
      buyerGoal?: string;
      budgetUsd?: number;
      timelineDays?: number;
    },
    auth?: AuthContext
  ) =>
    request<UnlockAndProjectResponse>('/api/buyer/unlock', {
      method: 'POST',
      body: JSON.stringify(payload),
      auth,
    }),

  listBuyerProjects: (auth: AuthContext) =>
    request<{ projects: Project[] } | Project[]>('/api/buyer/projects', { auth }).then((r) =>
      Array.isArray(r) ? r : r.projects
    ),

  getProjectDetail: (projectId: string, auth?: AuthContext) =>
    request<ProjectDetailResponse>(`/api/buyer/projects/${projectId}`, { auth }),

  commissionProject: (
    projectId: string,
    payload?: { budgetUsd?: number; timelineDays?: number; title?: string; buyerGoal?: string },
    auth?: AuthContext
  ) =>
    request<CommissionProjectResponse>(`/api/buyer/projects/${projectId}/commission`, {
      method: 'POST',
      body: JSON.stringify(payload ?? {}),
      auth,
    }),

  settleProject: (
    projectId: string,
    auth?: AuthContext
  ) =>
    request<SettleProjectResponse>(`/api/buyer/projects/${projectId}/settle`, {
      method: 'POST',
      body: JSON.stringify({}),
      auth,
    }),

  cancelProject: (projectId: string, auth?: AuthContext) =>
    request<{ project: Project; refundedUsdc: number; balanceUsdc: number }>(
      `/api/buyer/projects/${projectId}/cancel`,
      {
        method: 'POST',
        body: JSON.stringify({}),
        auth,
      }
    ),

  exportProjectBundle: (
    projectId: string,
    format: 'json' | 'md',
    auth?: AuthContext
  ) =>
    requestBlob(`/api/buyer/projects/${projectId}/export?format=${format}`, {
      method: 'GET',
      auth,
    }),

  getProvenance: (provenanceId: string, auth?: AuthContext) =>
    request<{ provenance: ProvenanceCertificate } | ProvenanceCertificate>(
      `/api/provenance/${provenanceId}`,
      { auth }
    ).then((r) => ('provenance' in r ? r.provenance : r)),

  // Ideator Vault
  submitIdea: (
    payload: {
      ideatorId: string;
      title: string;
      problemStatement: string;
      fullDescription: string;
      domain: string;
      targetAudience: string;
      techHints: string[];
    },
    auth?: AuthContext
  ) =>
    request<SubmitIdeaResponse>('/api/ideas', {
      method: 'POST',
      body: JSON.stringify(payload),
      auth,
    }),

  getMyIdeas: (auth: AuthContext) =>
    request<{ ideas: VaultIdea[] } | VaultIdea[]>('/api/ideas/mine', { auth }).then((r) =>
      Array.isArray(r) ? r : r.ideas
    ),

  extractIdeaDocument: (payload: IncomingChatAttachment, auth?: AuthContext) =>
    request<{
      extractedText: string;
      suggestedDraft: {
        title: string;
        problemStatement: string;
        fullDescription: string;
      };
    }>('/api/ideas/extract-document', {
      method: 'POST',
      body: JSON.stringify(payload),
      auth,
    }),

  updateIdea: (
    ideaId: string,
    payload: {
      ideatorId: string;
      title: string;
      problemStatement: string;
      fullDescription: string;
      domain: string;
      targetAudience: string;
      techHints: string[];
    },
    auth?: AuthContext
  ) =>
    request<SubmitIdeaResponse>(`/api/ideas/${ideaId}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
      auth,
    }),

  deleteIdea: (ideaId: string, auth?: AuthContext) =>
    request<{ deleted: boolean; ideaId: string }>(`/api/ideas/${ideaId}`, {
      method: 'DELETE',
      auth,
    }),

  // Worker Clean-Room Dispatch
  getAvailableTasks: (
    params: { taskKind?: TaskKind | 'all'; allRoles?: boolean } = {},
    auth?: AuthContext
  ) => {
    const qs = new URLSearchParams();
    if (params.taskKind && params.taskKind !== 'all') qs.set('taskKind', params.taskKind);
    if (params.allRoles !== false) qs.set('allRoles', 'true');
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<{
      tasks: CleanRoomTaskPacket[];
      gateMessage?: string;
      unlockedPaidTasks?: boolean;
      actorLevel?: string;
    } | CleanRoomTaskPacket[]>(
      `/api/tasks/available${suffix}`,
      { auth }
    ).then((r) => (Array.isArray(r) ? { tasks: r } : r));
  },

  getMyTasks: (auth: AuthContext) =>
    request<{ tasks: CleanRoomTaskPacket[]; submissionsByTaskId?: Record<string, TaskSubmission[]> } | CleanRoomTaskPacket[]>(
      '/api/tasks/mine',
      { auth }
    ).then((r) => (Array.isArray(r) ? r : r.tasks)),

  getMyTasksWithSubmissions: (auth: AuthContext) =>
    request<{
      tasks: CleanRoomTaskPacket[];
      submissionsByTaskId?: Record<string, TaskSubmission[]>;
    }>('/api/tasks/mine', { auth }),

  releaseTask: (taskId: string, auth: AuthContext) =>
    request<{ task: CleanRoomTaskPacket }>(`/api/tasks/${taskId}/release`, {
      method: 'POST',
      body: JSON.stringify({}),
      auth,
    }),

  claimTask: (taskId: string, auth: AuthContext) =>
    request<{ task: CleanRoomTaskPacket }>(`/api/tasks/${taskId}/claim`, {
      method: 'POST',
      body: JSON.stringify({ workerActorId: auth.actorId }),
      auth,
    }),

  verifyTaskSandbox: (
    taskId: string,
    deliverableArtifact: Record<string, unknown>,
    auth?: AuthContext
  ) =>
    request<SandboxVerificationResponse>(`/api/tasks/${taskId}/verify-sandbox`, {
      method: 'POST',
      body: JSON.stringify({ deliverableArtifact }),
      auth,
    }),

  submitTaskDeliverable: (
    taskId: string,
    payload: {
      workerActorId: string;
      summary: string;
      deliverableArtifact: Record<string, unknown>;
    },
    auth?: AuthContext
  ) =>
    request<{
      task: CleanRoomTaskPacket;
      submission: TaskSubmission;
      sandbox: SandboxVerificationResponse;
    }>(
      `/api/tasks/${taskId}/submit`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
        auth,
      }
    ),

  // Jury & OSS Proving Ground
  getJuryQueue: (
    auth?: AuthContext,
    statusFilter?: 'pending' | 'all' | 'approved' | 'revision_requested'
  ) => {
    const qs = statusFilter && statusFilter !== 'pending' ? `?status=${statusFilter}` : '';
    return request<JuryQueueResponse>(`/api/jury/queue${qs}`, { auth });
  },

  castJuryVote: (
    payload: {
      submissionId: string;
      jurorActorId: string;
      score: number;
      passed: boolean;
      structuredComments: JuryStructuredComments;
    },
    auth?: AuthContext
  ) =>
    request<CastJuryVoteResponse>('/api/jury/vote', {
      method: 'POST',
      body: JSON.stringify(payload),
      auth,
    }),

  getOssTickets: (auth?: AuthContext) =>
    request<OssTicketsResponse>('/api/oss/tickets', { auth }),

  claimOssTicket: (ticketId: string, auth: AuthContext) =>
    request<{ ticket: OssTicket }>(`/api/oss/tickets/${ticketId}/claim`, {
      method: 'POST',
      body: JSON.stringify({ actorId: auth.actorId }),
      auth,
    }),

  releaseOssTicket: (ticketId: string, auth: AuthContext) =>
    request<{ ticket: OssTicket }>(`/api/oss/tickets/${ticketId}/release`, {
      method: 'POST',
      body: JSON.stringify({}),
      auth,
    }),

  submitOssTicket: (
    ticketId: string,
    payload: {
      actorId: string;
      submissionPrUrl?: string;
      patchContent?: string;
      files?: Record<string, string>;
      summary?: string;
      notes?: string;
    },
    auth?: AuthContext
  ) =>
    request<{
      ticket: OssTicket;
      actor?: ActorPublic;
      approved: boolean;
      xpAwarded?: number;
      leveledUp?: boolean;
      aiReviewNotes?: string;
      providerUsed?: string;
      checkedCriteria?: string[];
    }>(`/api/oss/tickets/${ticketId}/submit`, {
      method: 'POST',
      body: JSON.stringify(payload),
      auth,
    }),

  getAuthMe: (auth?: AuthContext) =>
    request<{
      actor: ActorPublic;
      authMethod: string;
      balanceCredits: number;
      balanceUsdc: number;
    }>('/api/auth/me', { auth }),
};

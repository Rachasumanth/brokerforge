import type {
  ActorKind,
  ActorPublic,
  ActorRole,
  BlindIdeaTeaser,
  ComparisonBenchmark,
  CleanRoomTaskPacket,
  CreditsLedgerEntry,
  DesiredAssetType,
  E2ESimulationEvent,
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

export interface E2ESimulationRunResponse {
  events: E2ESimulationEvent[];
  summary?: {
    passed?: boolean;
    durationMs?: number;
    rail?: string;
    ideaId?: string;
    projectId?: string;
    taskCount?: number;
    aiEmployeeTasksExecuted?: number;
    externalWorkerTasksCompleted?: number;
    juryVotesCast?: number;
    onChainTokenId?: string | null;
    lockTxHash?: string | null;
    releaseTxHash?: string | null;
    mintTxHash?: string | null;
    [key: string]: unknown;
  };
  artifacts?: Record<string, unknown>;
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

export interface BrokerChatResponse {
  reply: string;
  intent:
    | 'discover_ideas'
    | 'compare_benchmark'
    | 'audit_idea'
    | 'worker_queue'
    | 'run_e2e_sim'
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
    simConfig?: { domain: string; budgetUsd: number; useEvm: boolean };
    stats?: {
      vaultIdeasCount: number;
      openTasksCount: number;
      juryQueueCount: number;
      evmConnected: boolean;
      chainId: number | null;
    };
  };
}

export const api = {
  // Health, Broker Chat & Benchmark
  getHealth: () => request<HealthResponse>('/health'),

  getBrokerSummary: (auth?: AuthContext) =>
    request<BrokerSummaryResponse>('/api/broker/summary', { auth }),

  chatWithBroker: (
    payload: {
      message: string;
      history?: Array<{ role: 'user' | 'assistant'; content: string }>;
      desiredAsset?: DesiredAssetType;
      budgetUsd?: number;
      domain?: string;
    },
    auth?: AuthContext
  ) =>
    request<BrokerChatResponse>('/api/broker/chat', {
      method: 'POST',
      body: JSON.stringify(payload),
      auth,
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

  // Buyer Deal Room
  getBuyerCredits: (auth: AuthContext) =>
    request<BuyerCreditsResponse>('/api/buyer/credits', { auth }),

  topupBuyerCredits: (
    payload: { actorId: string; creditsAmount: number; planName?: string },
    auth?: AuthContext
  ) =>
    request<{
      entry: CreditsLedgerEntry;
      balanceCredits: number;
      balanceUsdc: number;
    }>('/api/buyer/credits/topup', {
      method: 'POST',
      body: JSON.stringify(payload),
      auth,
    }),

  discoverIdeas: (
    payload: {
      buyerId?: string;
      goal: string;
      budgetUsd: number;
      timelineDays: number;
      domain: string;
      desiredAsset: DesiredAssetType;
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
    payload?: { useEvm?: boolean },
    auth?: AuthContext
  ) =>
    request<SettleProjectResponse>(`/api/buyer/projects/${projectId}/settle`, {
      method: 'POST',
      body: JSON.stringify({ forceOffchain: payload?.useEvm === false }),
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
    request<{ tasks: CleanRoomTaskPacket[] } | CleanRoomTaskPacket[]>('/api/tasks/mine', {
      auth,
    }).then((r) => (Array.isArray(r) ? r : r.tasks)),

  claimTask: (taskId: string, auth: AuthContext) =>
    request<{ task: CleanRoomTaskPacket }>(`/api/tasks/${taskId}/claim`, {
      method: 'POST',
      body: JSON.stringify({ workerActorId: auth.actorId }),
      auth,
    }),

  submitTaskDeliverable: (
    taskId: string,
    payload: {
      workerActorId: string;
      summary: string;
      deliverableArtifact: Record<string, unknown>;
      testResults: Record<string, unknown>;
      sandboxLogs: string[];
    },
    auth?: AuthContext
  ) =>
    request<{ task: CleanRoomTaskPacket; submission: TaskSubmission }>(
      `/api/tasks/${taskId}/submit`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
        auth,
      }
    ),

  // Jury & OSS Proving Ground
  getJuryQueue: (auth?: AuthContext) =>
    request<JuryQueueResponse>('/api/jury/queue', { auth }),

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

  submitOssTicket: (
    ticketId: string,
    payload: { actorId: string; submissionPrUrl: string; notes?: string },
    auth?: AuthContext
  ) =>
    request<{
      ticket: OssTicket;
      actor?: ActorPublic;
      xpAwarded?: number;
      leveledUp?: boolean;
      aiReviewNotes?: string;
    }>(`/api/oss/tickets/${ticketId}/submit`, {
      method: 'POST',
      body: JSON.stringify(payload),
      auth,
    }),

  // Live E2E Agent Simulator
  runE2ESimulation: (
    payload?: { useEvm?: boolean; domain?: string; budgetUsd?: number },
    auth?: AuthContext
  ) =>
    request<E2ESimulationRunResponse>('/api/simulator/run', {
      method: 'POST',
      body: JSON.stringify({
        domain: payload?.domain,
        budgetUsd: payload?.budgetUsd,
        forceOffchain: payload?.useEvm === false,
      }),
      auth,
    }),

  streamE2ESimulation: async (
    payload: { useEvm?: boolean; domain?: string; budgetUsd?: number },
    onEvent: (event: E2ESimulationEvent) => void,
    auth?: AuthContext
  ): Promise<E2ESimulationRunResponse> => {
    const headers = new Headers({
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    });
    if (auth?.apiKey) headers.set('x-api-key', auth.apiKey);
    else if (auth?.actorId) headers.set('x-actor-id', auth.actorId);

    const apiBase = getApiBaseUrl();
    const res = await fetch(`${apiBase}/api/simulator/run?stream=true`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        domain: payload.domain,
        budgetUsd: payload.budgetUsd,
        forceOffchain: payload.useEvm === false,
      }),
      cache: 'no-store',
    });

    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new ApiError(txt || `Simulation failed (${res.status})`, res.status);
    }

    const ct = res.headers.get('content-type') || '';
    if (!ct.includes('text/event-stream') || !res.body) {
      const json = (await res.json()) as E2ESimulationRunResponse;
      for (const ev of json.events || []) onEvent(ev);
      return json;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    const events: E2ESimulationEvent[] = [];
    let finalSummary: E2ESimulationRunResponse | null = null;
    let streamError: string | null = null;

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const blocks = buffer.split('\n\n');
      buffer = blocks.pop() ?? '';

      for (const block of blocks) {
        const lines = block.split('\n');
        let eventName = 'message';
        const dataLines: string[] = [];
        for (const line of lines) {
          if (line.startsWith('event:')) eventName = line.slice(6).trim();
          else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
        }
        if (dataLines.length === 0) continue;
        try {
          const parsed = JSON.parse(dataLines.join('\n'));
          if (eventName === 'error' && parsed && typeof parsed.error === 'string') {
            streamError = parsed.error;
          } else if (
            eventName === 'complete' ||
            eventName === 'done' ||
            ('events' in parsed && 'summary' in parsed)
          ) {
            finalSummary = parsed as E2ESimulationRunResponse;
          } else if ('stage' in parsed && 'step' in parsed) {
            const ev = parsed as E2ESimulationEvent;
            events.push(ev);
            onEvent(ev);
          }
        } catch {
          // skip malformed chunk
        }
      }
    }

    if (streamError) {
      throw new ApiError(streamError, 500);
    }
    if (finalSummary) return finalSummary;
    return {
      events,
      summary: { passed: events.every((e) => e.status !== 'failed') },
    };
  },
};

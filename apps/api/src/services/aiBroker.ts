import {
  AiEmployeeExecutionResult,
  AuditIdeaInput,
  BenchmarkOptions,
  BenchmarkPlatformMetrics,
  CreateRouterOptions,
  DecomposeAndRouteInput,
  DiscoverAndMatchInput,
  LLMRouter,
  RunAiEmployeeInput,
  SynthesizeJuryInput,
  SynthesizeJuryResult,
  auditIdea,
  createLLMRouterFromEnv,
  decomposeAndRoute,
  discoverAndMatch,
  generateComparisonBenchmark,
  loadBrokerEnv,
  parseProviderKeys,
  resolveAiEmployeeName,
  runAiEmployee,
  synthesizeJuryFeedback,
} from '@brokerforge/ai-broker';
import { query } from '@brokerforge/db';
import {
  BenchmarkRequest,
  BuyerDiscoveryResponse,
  ComparisonBenchmark,
  DecomposeProjectResponse,
  IdeaAuditResult,
  LLMProviderHealth,
  TaskKind,
} from '@brokerforge/shared';
import { nodeSandboxProvider } from './sandbox.js';

const REMOTE_KEY_ENV_VARS = [
  'GROQ_API_KEYS',
  'OPENROUTER_API_KEYS',
  'COHERE_API_KEYS',
  'GOOGLE_API_KEYS',
  'MISTRAL_API_KEYS',
  'NVIDIA_API_KEYS',
  'CLOUDFLARE_API_KEYS',
] as const;

let singletonRouter: LLMRouter | null = null;

export function hasConfiguredRemoteLlmKeys(): boolean {
  loadBrokerEnv();
  return REMOTE_KEY_ENV_VARS.some((envVar) => parseProviderKeys(envVar).length > 0);
}

export function resetLlmRouterCache(): void {
  singletonRouter = null;
}

export function getLlmRouter(options?: CreateRouterOptions): LLMRouter {
  const remoteConfigured = hasConfiguredRemoteLlmKeys();
  if (!singletonRouter || options) {
    const router = createLLMRouterFromEnv({
      loadEnv: true,
      includeFallback: !remoteConfigured,
      timeoutMs: Number(process.env.LLM_TIMEOUT_MS || 30000),
      fetchFn: (input, init) => globalThis.fetch(input, init),
      ...options,
    });
    if (!options) {
      singletonRouter = router;
    }
    return router;
  }
  return singletonRouter;
}

export async function getLlmHealth(): Promise<LLMProviderHealth[]> {
  return getLlmRouter().getProviderHealth();
}

export async function brokerAuditIdea(input: AuditIdeaInput): Promise<IdeaAuditResult> {
  const allowFallback = input.allowFallback ?? !hasConfiguredRemoteLlmKeys();
  return auditIdea({
    ...input,
    router: input.router ?? getLlmRouter(),
    allowFallback,
  });
}

export async function brokerDiscoverAndMatch(
  input: DiscoverAndMatchInput
): Promise<BuyerDiscoveryResponse> {
  const allowFallback = input.allowFallback ?? !hasConfiguredRemoteLlmKeys();
  return discoverAndMatch({
    ...input,
    router: input.router ?? getLlmRouter(),
    allowFallback,
  });
}

export async function brokerDecomposeAndRoute(
  input: DecomposeAndRouteInput
): Promise<DecomposeProjectResponse> {
  const allowFallback = input.allowFallback ?? !hasConfiguredRemoteLlmKeys();
  return decomposeAndRoute({
    ...input,
    router: input.router ?? getLlmRouter(),
    allowFallback,
  });
}

export async function brokerRunAiEmployee(
  input: RunAiEmployeeInput
): Promise<AiEmployeeExecutionResult> {
  const allowFallback = input.allowFallback ?? !hasConfiguredRemoteLlmKeys();
  return runAiEmployee({
    ...input,
    router: input.router ?? getLlmRouter(),
    sandbox: input.sandbox ?? nodeSandboxProvider,
    allowFallback,
  });
}

export async function brokerSynthesizeJuryFeedback(
  input: SynthesizeJuryInput
): Promise<SynthesizeJuryResult> {
  const allowFallback = input.allowFallback ?? !hasConfiguredRemoteLlmKeys();
  return synthesizeJuryFeedback({
    ...input,
    router: input.router ?? getLlmRouter(),
    allowFallback,
  });
}

async function queryLivePlatformMetrics(): Promise<BenchmarkPlatformMetrics | undefined> {
  try {
    const [projRes, taskRes] = await Promise.all([
      query<{
        sample_projects: string;
        avg_budget_usd: string | null;
        avg_jury_score: string | null;
      }>(
        `SELECT
           COUNT(*)::text AS sample_projects,
           AVG(budget_usd)::text AS avg_budget_usd,
           AVG(jury_verification_score)::text AS avg_jury_score
         FROM projects`
      ),
      query<{
        total_tasks: string;
        avg_bounty_usdc: string | null;
      }>(
        `SELECT
           COUNT(*)::text AS total_tasks,
           AVG(bounty_usdc)::text AS avg_bounty_usdc
         FROM fungible_tasks
         WHERE status <> 'cancelled'`
      ),
    ]);

    const sampleProjects = Number(projRes.rows[0]?.sample_projects ?? 0);
    if (sampleProjects <= 0) return undefined;

    const totalTasks = Number(taskRes.rows[0]?.total_tasks ?? 0);
    return {
      sampleProjects,
      avgProjectBudgetUsd: Number(Number(projRes.rows[0]?.avg_budget_usd ?? 0).toFixed(2)),
      avgTaskBountyUsd: Number(Number(taskRes.rows[0]?.avg_bounty_usdc ?? 0).toFixed(2)),
      avgJuryScore: Number(Number(projRes.rows[0]?.avg_jury_score ?? 0).toFixed(2)),
      avgTasksPerProject: Number((totalTasks / sampleProjects).toFixed(2)),
    };
  } catch {
    return undefined;
  }
}

export async function brokerGenerateComparisonBenchmark(
  request: BenchmarkRequest,
  options: BenchmarkOptions = {}
): Promise<ComparisonBenchmark> {
  const platformMetrics = options.platformMetrics ?? (await queryLivePlatformMetrics());
  return generateComparisonBenchmark(request, {
    router: options.router ?? getLlmRouter(),
    useLlmSummary: options.useLlmSummary ?? true,
    platformMetrics,
  });
}

export function resolveAiEmployeePersona(taskKind: TaskKind): string {
  return resolveAiEmployeeName(taskKind);
}

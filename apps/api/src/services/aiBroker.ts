import {
  AiEmployeeExecutionResult,
  AuditIdeaInput,
  BenchmarkOptions,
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
  resolveAiEmployeeName,
  runAiEmployee,
  synthesizeJuryFeedback,
} from '@brokerforge/ai-broker';
import {
  BenchmarkRequest,
  BuyerDiscoveryResponse,
  ComparisonBenchmark,
  DecomposeProjectResponse,
  IdeaAuditResult,
  LLMProviderHealth,
  TaskKind,
} from '@brokerforge/shared';

let singletonRouter: LLMRouter | null = null;

export function getLlmRouter(options?: CreateRouterOptions): LLMRouter {
  if (!singletonRouter || options) {
    const router = createLLMRouterFromEnv({
      loadEnv: true,
      includeFallback: true,
      timeoutMs: Number(process.env.LLM_TIMEOUT_MS || 5000),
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
  return auditIdea({
    ...input,
    router: input.router ?? getLlmRouter(),
    allowFallback: input.allowFallback ?? true,
  });
}

export async function brokerDiscoverAndMatch(
  input: DiscoverAndMatchInput
): Promise<BuyerDiscoveryResponse> {
  return discoverAndMatch({
    ...input,
    router: input.router ?? getLlmRouter(),
    allowFallback: input.allowFallback ?? true,
  });
}

export async function brokerDecomposeAndRoute(
  input: DecomposeAndRouteInput
): Promise<DecomposeProjectResponse> {
  return decomposeAndRoute({
    ...input,
    router: input.router ?? getLlmRouter(),
    allowFallback: input.allowFallback ?? true,
  });
}

export async function brokerRunAiEmployee(
  input: RunAiEmployeeInput
): Promise<AiEmployeeExecutionResult> {
  return runAiEmployee({
    ...input,
    router: input.router ?? getLlmRouter(),
    allowFallback: input.allowFallback ?? true,
  });
}

export async function brokerSynthesizeJuryFeedback(
  input: SynthesizeJuryInput
): Promise<SynthesizeJuryResult> {
  return synthesizeJuryFeedback({
    ...input,
    router: input.router ?? getLlmRouter(),
    allowFallback: input.allowFallback ?? true,
  });
}

export async function brokerGenerateComparisonBenchmark(
  request: BenchmarkRequest,
  options: BenchmarkOptions = {}
): Promise<ComparisonBenchmark> {
  return generateComparisonBenchmark(request, {
    router: options.router ?? getLlmRouter(),
    useLlmSummary: options.useLlmSummary ?? true,
  });
}

export function resolveAiEmployeePersona(taskKind: TaskKind): string {
  return resolveAiEmployeeName(taskKind);
}

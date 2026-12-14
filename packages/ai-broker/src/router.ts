import {
  LLMGenerateRequest,
  LLMGenerateResponse,
  LLMProvider,
  LLMProviderHealth,
  LLMRouterInterface,
  LLMStructuredRequest,
  LLMStructuredResponse,
} from '@brokerforge/shared';
import { loadBrokerEnv } from './env.js';
import {
  CloudflareProvider,
  CohereProvider,
  DeterministicFallbackProvider,
  FetchLike,
  GoogleGeminiProvider,
  GroqProvider,
  KeyRotatingHttpProvider,
  MistralProvider,
  NvidiaProvider,
  OpenRouterProvider,
} from './providers.js';
import { computeTextEmbedding128 } from './similarity.js';

export interface CreateRouterOptions {
  loadEnv?: boolean;
  includeFallback?: boolean;
  forceFallbackOnly?: boolean;
  timeoutMs?: number;
  fetchFn?: FetchLike;
  providerOrder?: string[];
}

/**
 * Multi-provider LLM router with automatic key rotation, cross-provider failover,
 * health/latency telemetry, and optional deterministic fallback.
 */
export class LLMRouter implements LLMRouterInterface {
  private readonly providers: LLMProvider[] = [];
  private readonly fallbackProvider: DeterministicFallbackProvider | null;

  constructor(opts: { fallbackProvider?: DeterministicFallbackProvider | null } = {}) {
    this.fallbackProvider = opts.fallbackProvider ?? null;
  }

  registerProvider(provider: LLMProvider): void {
    const existingIdx = this.providers.findIndex((p) => p.id === provider.id);
    if (existingIdx >= 0) {
      this.providers[existingIdx] = provider;
    } else {
      this.providers.push(provider);
    }
  }

  getProviders(): LLMProvider[] {
    return [...this.providers];
  }

  getFallbackProvider(): DeterministicFallbackProvider | null {
    return this.fallbackProvider;
  }

  async routeAndGenerate(request: LLMGenerateRequest): Promise<LLMGenerateResponse> {
    const errors: string[] = [];

    for (const provider of this.providers) {
      if (!this.isProviderEligible(provider)) continue;
      try {
        return await provider.generateText(request);
      } catch (err) {
        errors.push(`${provider.id}: ${(err as Error).message}`);
      }
    }

    if (this.fallbackProvider) {
      return this.fallbackProvider.generateText(request);
    }

    throw new Error(
      `All LLM providers failed for text generation: ${errors.join(' | ') || 'no providers configured'}`
    );
  }

  async routeAndGenerateStructured<T>(
    request: LLMStructuredRequest<T>
  ): Promise<LLMStructuredResponse<T>> {
    const errors: string[] = [];

    for (const provider of this.providers) {
      if (!this.isProviderEligible(provider)) continue;
      try {
        return await provider.generateStructuredJSON(request);
      } catch (err) {
        errors.push(`${provider.id}: ${(err as Error).message}`);
      }
    }

    if (this.fallbackProvider) {
      return this.fallbackProvider.generateStructuredJSON(request);
    }

    throw new Error(
      `All LLM providers failed for structured schema "${request.schemaName}": ${
        errors.join(' | ') || 'no providers configured'
      }`
    );
  }

  async embedText(text: string): Promise<number[]> {
    const errors: string[] = [];

    for (const provider of this.providers) {
      if (!this.isProviderEligible(provider)) continue;
      if (typeof provider.embedText !== 'function') continue;
      try {
        return await provider.embedText(text);
      } catch (err) {
        errors.push(`${provider.id}: ${(err as Error).message}`);
      }
    }

    if (this.fallbackProvider) {
      return this.fallbackProvider.embedText
        ? this.fallbackProvider.embedText(text)
        : computeTextEmbedding128(text);
    }

    throw new Error(
      `All LLM providers failed for text embedding: ${errors.join(' | ') || 'no embedding providers configured'}`
    );
  }

  async embedTexts(texts: string[]): Promise<number[][]> {
    if (texts.length === 0) return [];
    const errors: string[] = [];

    for (const provider of this.providers) {
      if (!this.isProviderEligible(provider)) continue;
      const withBatch = provider as LLMProvider & { embedTexts?: (t: string[]) => Promise<number[][]> };
      if (typeof withBatch.embedTexts === 'function') {
        try {
          return await withBatch.embedTexts(texts);
        } catch (err) {
          errors.push(`${provider.id}: ${(err as Error).message}`);
        }
      } else if (typeof provider.embedText === 'function') {
        try {
          return await Promise.all(texts.map((t) => provider.embedText!(t)));
        } catch (err) {
          errors.push(`${provider.id}: ${(err as Error).message}`);
        }
      }
    }

    if (this.fallbackProvider) {
      return this.fallbackProvider.embedTexts(texts);
    }

    throw new Error(
      `All LLM providers failed for batch embeddings: ${errors.join(' | ') || 'no embedding providers configured'}`
    );
  }

  async getProviderHealth(): Promise<LLMProviderHealth[]> {
    const list = await Promise.all(this.providers.map((p) => p.healthCheck()));
    if (
      this.fallbackProvider &&
      !this.providers.some((p) => p.id === this.fallbackProvider?.id)
    ) {
      list.push(await this.fallbackProvider.healthCheck());
    }
    return list;
  }

  private isProviderEligible(provider: LLMProvider): boolean {
    if (provider instanceof KeyRotatingHttpProvider) {
      if (provider.configuredKeyCount === 0) return false;
      return provider.hasAnyNonDeadKeys();
    }
    return true;
  }
}

/**
 * Creates a default `LLMRouter` wired from environment variables with priority ordered
 * by observed free-tier reliability (`groq` -> `openrouter` -> `cohere` -> `google` -> `mistral` -> `nvidia` -> `cloudflare`).
 */
export function createLLMRouterFromEnv(options: CreateRouterOptions = {}): LLMRouter {
  if (options.loadEnv !== false) {
    loadBrokerEnv();
  }

  const fallback =
    options.includeFallback === false ? null : new DeterministicFallbackProvider();
  const router = new LLMRouter({ fallbackProvider: fallback });

  if (options.forceFallbackOnly) {
    if (fallback) router.registerProvider(fallback);
    return router;
  }

  const registry: Record<string, () => LLMProvider> = {
    groq: () => new GroqProvider({ timeoutMs: options.timeoutMs, fetchFn: options.fetchFn }),
    openrouter: () =>
      new OpenRouterProvider({ timeoutMs: options.timeoutMs, fetchFn: options.fetchFn }),
    cohere: () => new CohereProvider({ timeoutMs: options.timeoutMs, fetchFn: options.fetchFn }),
    google: () =>
      new GoogleGeminiProvider({ timeoutMs: options.timeoutMs, fetchFn: options.fetchFn }),
    mistral: () => new MistralProvider({ timeoutMs: options.timeoutMs, fetchFn: options.fetchFn }),
    nvidia: () => new NvidiaProvider({ timeoutMs: options.timeoutMs, fetchFn: options.fetchFn }),
    cloudflare: () =>
      new CloudflareProvider({ timeoutMs: options.timeoutMs, fetchFn: options.fetchFn }),
  };

  const order = options.providerOrder ?? [
    'groq',
    'openrouter',
    'cohere',
    'google',
    'mistral',
    'nvidia',
    'cloudflare',
  ];

  for (const id of order) {
    const factory = registry[id];
    if (factory) {
      router.registerProvider(factory());
    }
  }

  return router;
}

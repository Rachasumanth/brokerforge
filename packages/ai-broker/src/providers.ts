import crypto from 'node:crypto';
import {
  LLMGenerateRequest,
  LLMGenerateResponse,
  LLMProvider,
  LLMProviderHealth,
  LLMStructuredRequest,
  LLMStructuredResponse,
} from '@brokerforge/shared';
import { parseProviderKeys, redactSecrets } from './env.js';
import { describeZodSchema, parseAndValidateStructuredOutput } from './jsonParser.js';
import { computeTextEmbedding128, l2Normalize } from './similarity.js';

export type FetchLike = typeof fetch;

export class LLMProviderError extends Error {
  readonly providerId: string;
  readonly statusCode: number;
  readonly retryable: boolean;
  readonly permanentKeyFailure: boolean;

  constructor(
    message: string,
    opts: {
      providerId: string;
      statusCode: number;
      retryable: boolean;
      permanentKeyFailure?: boolean;
    }
  ) {
    super(message);
    this.name = 'LLMProviderError';
    this.providerId = opts.providerId;
    this.statusCode = opts.statusCode;
    this.retryable = opts.retryable;
    this.permanentKeyFailure = Boolean(opts.permanentKeyFailure);
  }
}

interface KeySlotState {
  permanentlyInvalid: boolean;
  cooldownUntilMs: number;
}

export interface ProviderOptions {
  keys?: string[];
  model?: string;
  embeddingModel?: string;
  embeddingDimensions?: number;
  maxEmbeddingCacheSize?: number;
  timeoutMs?: number;
  cooldownMs?: number;
  fetchFn?: FetchLike;
}

/**
 * Shared key-rotating HTTP base class for external LLM API providers.
 * Handles key rotation, rate-limit cooldowns, dead-key deactivation, latency stats, and secret redaction.
 */
export abstract class KeyRotatingHttpProvider implements LLMProvider {
  abstract readonly id: string;
  abstract readonly name: string;

  protected readonly keys: string[];
  protected readonly defaultModel: string;
  protected readonly timeoutMs: number;
  protected readonly cooldownMs: number;
  protected readonly fetchFn: FetchLike;

  protected activeKeyIndex = 0;
  protected keyStates: KeySlotState[];
  protected successCount = 0;
  protected failureCount = 0;
  protected totalLatencyMs = 0;
  protected lastError: string | null = null;

  constructor(opts: {
    keys: string[];
    defaultModel: string;
    timeoutMs?: number;
    cooldownMs?: number;
    fetchFn?: FetchLike;
  }) {
    this.keys = opts.keys;
    this.defaultModel = opts.defaultModel;
    this.timeoutMs = opts.timeoutMs ?? 20_000;
    this.cooldownMs = opts.cooldownMs ?? 15_000;
    this.fetchFn = opts.fetchFn ?? globalThis.fetch;
    this.keyStates = this.keys.map(() => ({
      permanentlyInvalid: false,
      cooldownUntilMs: 0,
    }));
  }

  get configuredKeyCount(): number {
    return this.keys.length;
  }

  hasUsableKeys(nowMs = Date.now()): boolean {
    return this.keyStates.some(
      (state) => !state.permanentlyInvalid && state.cooldownUntilMs <= nowMs
    );
  }

  hasAnyNonDeadKeys(): boolean {
    return this.keyStates.some((state) => !state.permanentlyInvalid);
  }

  protected abstract invokeApi(
    apiKey: string,
    request: LLMGenerateRequest,
    jsonMode: boolean
  ): Promise<{
    text: string;
    model: string;
    usage?: LLMGenerateResponse['usage'];
  }>;

  async generateText(request: LLMGenerateRequest): Promise<LLMGenerateResponse> {
    return this.executeWithRotation(request, false);
  }

  async generateStructuredJSON<T>(
    request: LLMStructuredRequest<T>
  ): Promise<LLMStructuredResponse<T>> {
    const schemaShape = describeZodSchema(request.schema);
    const augmentedMessages = [
      {
        role: 'system' as const,
        content: [
          `You must respond with valid JSON ONLY matching schema "${request.schemaName}".`,
          `Schema shape: ${schemaShape}`,
          'Do not wrap output in markdown fences or include explanatory prose outside the JSON object.',
        ].join('\n'),
      },
      ...request.messages,
    ];

    const enrichedRequest: LLMGenerateRequest = {
      ...request,
      maxTokens: Math.max(request.maxTokens ?? 1400, 1200),
      messages: augmentedMessages,
    };

    const rawRes = await this.executeWithRotation(enrichedRequest, true);
    try {
      const data = parseAndValidateStructuredOutput(rawRes.text, request.schema);
      return {
        ...rawRes,
        data,
      };
    } catch (parseErr) {
      const msg = redactSecrets(
        `Structured JSON validation failed for ${request.schemaName}: ${(parseErr as Error).message}`,
        this.keys
      );
      this.failureCount++;
      this.lastError = msg;
      throw new LLMProviderError(msg, {
        providerId: this.id,
        statusCode: 422,
        retryable: true,
      });
    }
  }

  async healthCheck(): Promise<LLMProviderHealth> {
    const avgLatencyMs =
      this.successCount > 0 ? Math.round(this.totalLatencyMs / this.successCount) : null;
    const usable = this.keys.length > 0 && this.hasAnyNonDeadKeys();
    const healthy = usable && (this.successCount > 0 || this.failureCount === 0 || this.hasUsableKeys());
    return {
      providerId: this.id,
      healthy,
      configuredKeys: this.keys.length,
      activeKeyIndex: this.activeKeyIndex,
      successCount: this.successCount,
      failureCount: this.failureCount,
      lastError: this.lastError,
      avgLatencyMs,
    };
  }

  protected async runWithKeyRotation<T>(
    operation: (apiKey: string) => Promise<T>
  ): Promise<{ value: T; latencyMs: number }> {
    if (this.keys.length === 0) {
      const msg = `${this.id}: no API keys configured`;
      this.lastError = msg;
      throw new LLMProviderError(msg, {
        providerId: this.id,
        statusCode: 0,
        retryable: false,
      });
    }

    const now = Date.now();
    const candidateIndices: number[] = [];
    const coolingIndices: number[] = [];

    for (let offset = 0; offset < this.keys.length; offset++) {
      const idx = (this.activeKeyIndex + offset) % this.keys.length;
      const state = this.keyStates[idx];
      if (state.permanentlyInvalid) continue;
      if (state.cooldownUntilMs <= now) {
        candidateIndices.push(idx);
      } else {
        coolingIndices.push(idx);
      }
    }

    const tryOrder = candidateIndices.length > 0 ? candidateIndices : coolingIndices;
    if (tryOrder.length === 0) {
      const msg = `${this.id}: all configured keys are marked invalid`;
      this.lastError = msg;
      throw new LLMProviderError(msg, {
        providerId: this.id,
        statusCode: 401,
        retryable: false,
        permanentKeyFailure: true,
      });
    }

    let lastCaught: LLMProviderError | null = null;
    for (const idx of tryOrder) {
      const started = Date.now();
      try {
        const value = await operation(this.keys[idx]);
        const latencyMs = Date.now() - started;
        this.activeKeyIndex = idx;
        this.keyStates[idx].cooldownUntilMs = 0;
        this.successCount++;
        this.totalLatencyMs += latencyMs;
        this.lastError = null;
        return { value, latencyMs };
      } catch (err) {
        const providerErr =
          err instanceof LLMProviderError
            ? err
            : new LLMProviderError(
                redactSecrets((err as Error).message || String(err), this.keys),
                {
                  providerId: this.id,
                  statusCode: 0,
                  retryable: true,
                }
              );

        this.failureCount++;
        this.lastError = redactSecrets(providerErr.message, this.keys);
        lastCaught = providerErr;

        if (providerErr.permanentKeyFailure) {
          this.keyStates[idx].permanentlyInvalid = true;
        } else if (providerErr.statusCode === 429 || providerErr.statusCode >= 500 || providerErr.statusCode === 0) {
          this.keyStates[idx].cooldownUntilMs = Date.now() + this.cooldownMs;
        }

        // Advance active index so next attempt starts at the next key
        this.activeKeyIndex = (idx + 1) % this.keys.length;
      }
    }

    throw (
      lastCaught ??
      new LLMProviderError(`${this.id}: all key attempts failed`, {
        providerId: this.id,
        statusCode: 503,
        retryable: true,
      })
    );
  }

  private async executeWithRotation(
    request: LLMGenerateRequest,
    jsonMode: boolean
  ): Promise<LLMGenerateResponse> {
    const { value: result, latencyMs } = await this.runWithKeyRotation((apiKey) =>
      this.invokeApi(apiKey, request, jsonMode)
    );
    return {
      text: result.text,
      providerId: this.id,
      model: result.model,
      latencyMs,
      usage: result.usage,
    };
  }

  protected async fetchJsonWithTimeout(
    url: string,
    init: RequestInit
  ): Promise<{ status: number; ok: boolean; json: Record<string, unknown>; rawText: string }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await this.fetchFn(url, {
        ...init,
        signal: controller.signal,
      });
      const rawText = await response.text();
      let parsed: Record<string, unknown> = {};
      try {
        parsed = JSON.parse(rawText) as Record<string, unknown>;
      } catch {
        parsed = {};
      }
      return {
        status: response.status,
        ok: response.ok,
        json: parsed,
        rawText,
      };
    } catch (err) {
      const msg = redactSecrets((err as Error).message || String(err), this.keys);
      throw new LLMProviderError(`${this.id} request error: ${msg}`, {
        providerId: this.id,
        statusCode: 0,
        retryable: true,
      });
    } finally {
      clearTimeout(timer);
    }
  }

  protected classifyHttpFailure(status: number, bodySnippet: string): LLMProviderError {
    const safeSnippet = redactSecrets(bodySnippet.slice(0, 220).replace(/\s+/g, ' '), this.keys);
    const permanentKeyFailure = status === 401 || status === 402 || status === 403;
    const retryable = status === 429 || status >= 500 || status === 408;
    return new LLMProviderError(`${this.id} HTTP ${status}: ${safeSnippet}`, {
      providerId: this.id,
      statusCode: status,
      retryable: retryable || permanentKeyFailure,
      permanentKeyFailure,
    });
  }
}

/**
 * Shared OpenAI-compatible Chat Completions implementation used by Groq, OpenRouter, Mistral, and NVIDIA NIM.
 */
abstract class OpenAICompatibleProvider extends KeyRotatingHttpProvider {
  protected abstract readonly endpointUrl: string;
  protected readonly extraHeaders: Record<string, string> = {};
  protected readonly supportsResponseFormat: boolean = true;

  protected getExtraRequestFields(
    _request: LLMGenerateRequest,
    _jsonMode: boolean
  ): Record<string, unknown> {
    return {};
  }

  private async postChatCompletion(
    apiKey: string,
    payload: Record<string, unknown>
  ): Promise<{ status: number; ok: boolean; json: Record<string, unknown>; rawText: string }> {
    return this.fetchJsonWithTimeout(this.endpointUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${apiKey}`,
        ...this.extraHeaders,
      },
      body: JSON.stringify(payload),
    });
  }

  protected async invokeApi(
    apiKey: string,
    request: LLMGenerateRequest,
    jsonMode: boolean
  ): Promise<{
    text: string;
    model: string;
    usage?: LLMGenerateResponse['usage'];
  }> {
    const model = request.model ?? this.defaultModel;
    const imageAttachments = (request.attachments ?? []).filter((a) =>
      a.mimeType.toLowerCase().startsWith('image/') && a.dataUrl.startsWith('data:image/')
    );

    const buildWireMessages = (includeImages: boolean): Array<Record<string, unknown>> => {
      if (!includeImages || imageAttachments.length === 0) {
        return request.messages.map((m) => ({ role: m.role, content: m.content }));
      }
      const lastUserIdx = request.messages.map((m) => m.role).lastIndexOf('user');
      return request.messages.map((m, idx) => {
        if (idx !== lastUserIdx) {
          return { role: m.role, content: m.content };
        }
        return {
          role: m.role,
          content: [
            { type: 'text', text: m.content },
            ...imageAttachments.map((img) => ({
              type: 'image_url',
              image_url: { url: img.dataUrl },
            })),
          ],
        };
      });
    };

    const basePayload: Record<string, unknown> = {
      model,
      messages: buildWireMessages(imageAttachments.length > 0),
      temperature: request.temperature ?? (jsonMode ? 0.15 : 0.4),
      max_tokens: request.maxTokens ?? 1400,
      ...this.getExtraRequestFields(request, jsonMode),
    };

    if (jsonMode && this.supportsResponseFormat) {
      basePayload.response_format = { type: 'json_object' };
    }

    let res = await this.postChatCompletion(apiKey, basePayload);

    // Some models (e.g., certain OpenRouter free routes) reject response_format, reasoning, or image_url with 400/415/422; retry cleanly as plain JSON/text.
    if (
      !res.ok &&
      (res.status === 400 || res.status === 415 || res.status === 422) &&
      (basePayload.response_format || basePayload.reasoning || imageAttachments.length > 0)
    ) {
      delete basePayload.response_format;
      delete basePayload.reasoning;
      if (imageAttachments.length > 0) {
        basePayload.messages = buildWireMessages(false);
      }
      res = await this.postChatCompletion(apiKey, basePayload);
    }

    if (!res.ok) {
      throw this.classifyHttpFailure(res.status, res.rawText);
    }

    let choices = res.json.choices as Array<Record<string, unknown>> | undefined;
    let choice = choices?.[0];
    let message = choice?.message as Record<string, unknown> | undefined;
    let content = typeof message?.content === 'string' ? message.content : '';
    const finishReason = typeof choice?.finish_reason === 'string' ? choice.finish_reason : '';

    // Thinking/reasoning models routed dynamically (e.g., openrouter/free) can exhaust max_tokens on hidden reasoning tokens and return null content.
    if (!content.trim() && (finishReason === 'length' || this.id === 'openrouter')) {
      const retryPayload: Record<string, unknown> = {
        ...basePayload,
        max_tokens: Math.max(Number(basePayload.max_tokens || 1400), 3200),
      };
      if (finishReason === 'length' && retryPayload.reasoning) {
        delete retryPayload.reasoning;
      }
      const retryRes = await this.postChatCompletion(apiKey, retryPayload);
      if (retryRes.ok) {
        res = retryRes;
        choices = res.json.choices as Array<Record<string, unknown>> | undefined;
        choice = choices?.[0];
        message = choice?.message as Record<string, unknown> | undefined;
        content = typeof message?.content === 'string' ? message.content : '';
      }
    }

    if (!content.trim()) {
      throw new LLMProviderError(`${this.id} returned empty completion text`, {
        providerId: this.id,
        statusCode: 502,
        retryable: true,
      });
    }

    const usageObj = res.json.usage as Record<string, unknown> | undefined;
    const usage = usageObj
      ? {
          promptTokens: typeof usageObj.prompt_tokens === 'number' ? usageObj.prompt_tokens : undefined,
          completionTokens:
            typeof usageObj.completion_tokens === 'number' ? usageObj.completion_tokens : undefined,
          totalTokens: typeof usageObj.total_tokens === 'number' ? usageObj.total_tokens : undefined,
        }
      : undefined;

    return {
      text: content,
      model: typeof res.json.model === 'string' ? res.json.model : model,
      usage,
    };
  }
}

export class GroqProvider extends OpenAICompatibleProvider {
  readonly id = 'groq';
  readonly name = 'Groq Cloud';
  protected readonly endpointUrl = 'https://api.groq.com/openai/v1/chat/completions';

  constructor(opts: ProviderOptions = {}) {
    super({
      keys: opts.keys ?? parseProviderKeys('GROQ_API_KEYS'),
      defaultModel: opts.model ?? 'openai/gpt-oss-20b',
      timeoutMs: opts.timeoutMs,
      cooldownMs: opts.cooldownMs,
      fetchFn: opts.fetchFn,
    });
  }
}

export const OPENROUTER_DEFAULT_EMBEDDING_MODEL = 'nvidia/nemotron-3.5-embed-1b:free';
export const OPENROUTER_DEFAULT_EMBEDDING_DIMENSIONS = 128;

export class OpenRouterProvider extends OpenAICompatibleProvider {
  readonly id = 'openrouter';
  readonly name = 'OpenRouter';
  protected readonly endpointUrl = 'https://openrouter.ai/api/v1/chat/completions';
  protected readonly embeddingsEndpointUrl = 'https://openrouter.ai/api/v1/embeddings';
  protected override readonly extraHeaders = {
    'HTTP-Referer': 'https://brokerforge.local',
    'X-Title': 'BrokerForge AI Broker',
  };

  private readonly embeddingModel: string;
  private readonly embeddingDimensions: number;
  private readonly maxEmbeddingCacheSize: number;
  private readonly embeddingCache = new Map<string, number[]>();

  protected override getExtraRequestFields(): Record<string, unknown> {
    return {
      reasoning: { enabled: false },
    };
  }

  constructor(opts: ProviderOptions = {}) {
    super({
      keys: opts.keys ?? parseProviderKeys('OPENROUTER_API_KEYS'),
      defaultModel: opts.model ?? (process.env.OPENROUTER_MODEL?.trim() || 'openrouter/free'),
      timeoutMs: opts.timeoutMs ?? 25_000,
      cooldownMs: opts.cooldownMs,
      fetchFn: opts.fetchFn,
    });
    this.embeddingModel = opts.embeddingModel ?? OPENROUTER_DEFAULT_EMBEDDING_MODEL;
    this.embeddingDimensions = opts.embeddingDimensions ?? OPENROUTER_DEFAULT_EMBEDDING_DIMENSIONS;
    this.maxEmbeddingCacheSize = Math.max(16, opts.maxEmbeddingCacheSize ?? 2048);
  }

  private normalizeEmbeddingInput(text: string): string {
    return text.trim().replace(/\s+/g, ' ');
  }

  private computeEmbeddingCacheKey(normalizedText: string): string {
    return crypto
      .createHash('sha256')
      .update(`${this.embeddingModel}:${this.embeddingDimensions}:${normalizedText}`)
      .digest('hex');
  }

  private setCachedEmbedding(cacheKey: string, vec: number[]): void {
    if (this.embeddingCache.has(cacheKey)) {
      this.embeddingCache.delete(cacheKey);
    }
    this.embeddingCache.set(cacheKey, vec);
    while (this.embeddingCache.size > this.maxEmbeddingCacheSize) {
      const oldestKey = this.embeddingCache.keys().next().value;
      if (!oldestKey) break;
      this.embeddingCache.delete(oldestKey);
    }
  }

  async embedText(text: string): Promise<number[]> {
    const [vec] = await this.embedTexts([text]);
    return vec;
  }

  async embedTexts(texts: string[]): Promise<number[][]> {
    if (texts.length === 0) return [];

    const itemKeys: string[] = [];
    const uncachedOrder: Array<{ cacheKey: string; apiInput: string }> = [];
    const seenUncached = new Set<string>();

    for (const rawText of texts) {
      const normalized = this.normalizeEmbeddingInput(rawText);
      const cacheKey = this.computeEmbeddingCacheKey(normalized);
      itemKeys.push(cacheKey);
      if (!this.embeddingCache.has(cacheKey) && !seenUncached.has(cacheKey)) {
        seenUncached.add(cacheKey);
        uncachedOrder.push({ cacheKey, apiInput: normalized || ' ' });
      }
    }

    if (uncachedOrder.length > 0) {
      const { value: vectors } = await this.runWithKeyRotation(async (apiKey) => {
        const res = await this.fetchJsonWithTimeout(this.embeddingsEndpointUrl, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${apiKey}`,
            ...this.extraHeaders,
          },
          body: JSON.stringify({
            model: this.embeddingModel,
            input:
              uncachedOrder.length === 1
                ? uncachedOrder[0].apiInput
                : uncachedOrder.map((u) => u.apiInput),
            dimensions: this.embeddingDimensions,
          }),
        });

        if (!res.ok) {
          throw this.classifyHttpFailure(res.status, res.rawText);
        }

        const rawData = res.json.data;
        if (!Array.isArray(rawData) || rawData.length < uncachedOrder.length) {
          throw new LLMProviderError(
            `${this.id} embeddings response missing data entries (expected ${uncachedOrder.length}, got ${Array.isArray(rawData) ? rawData.length : 0})`,
            {
              providerId: this.id,
              statusCode: 502,
              retryable: true,
            }
          );
        }

        const ordered = new Array<number[]>(uncachedOrder.length);
        for (let i = 0; i < rawData.length; i++) {
          const entry = rawData[i] as Record<string, unknown> | undefined;
          const idx = typeof entry?.index === 'number' ? entry.index : i;
          if (idx < 0 || idx >= uncachedOrder.length) continue;

          const rawVec = entry?.embedding;
          if (
            !Array.isArray(rawVec) ||
            rawVec.length < this.embeddingDimensions ||
            !rawVec.every((n) => typeof n === 'number' && Number.isFinite(n))
          ) {
            throw new LLMProviderError(
              `${this.id} returned invalid embedding vector at index ${idx} (len=${Array.isArray(rawVec) ? rawVec.length : 0})`,
              {
                providerId: this.id,
                statusCode: 502,
                retryable: true,
              }
            );
          }

          const sliced = (rawVec as number[]).slice(0, this.embeddingDimensions);
          ordered[idx] = l2Normalize(sliced);
        }

        for (let i = 0; i < uncachedOrder.length; i++) {
          if (!ordered[i]) {
            throw new LLMProviderError(`${this.id} embeddings response omitted index ${i}`, {
              providerId: this.id,
              statusCode: 502,
              retryable: true,
            });
          }
        }

        return ordered;
      });

      for (let i = 0; i < uncachedOrder.length; i++) {
        this.setCachedEmbedding(uncachedOrder[i].cacheKey, vectors[i]);
      }
    }

    return itemKeys.map((key) => [...this.embeddingCache.get(key)!]);
  }
}

export class MistralProvider extends OpenAICompatibleProvider {
  readonly id = 'mistral';
  readonly name = 'Mistral AI';
  protected readonly endpointUrl = 'https://api.mistral.ai/v1/chat/completions';

  constructor(opts: ProviderOptions = {}) {
    super({
      keys: opts.keys ?? parseProviderKeys('MISTRAL_API_KEYS'),
      defaultModel: opts.model ?? 'mistral-small-latest',
      timeoutMs: opts.timeoutMs,
      cooldownMs: opts.cooldownMs,
      fetchFn: opts.fetchFn,
    });
  }
}

export class NvidiaProvider extends OpenAICompatibleProvider {
  readonly id = 'nvidia';
  readonly name = 'NVIDIA NIM';
  protected readonly endpointUrl = 'https://integrate.api.nvidia.com/v1/chat/completions';
  protected override readonly supportsResponseFormat = false;

  constructor(opts: ProviderOptions = {}) {
    super({
      keys: opts.keys ?? parseProviderKeys('NVIDIA_API_KEYS'),
      defaultModel: opts.model ?? 'nvidia/nemotron-3.5-lightning-30b-a3b',
      timeoutMs: opts.timeoutMs,
      cooldownMs: opts.cooldownMs,
      fetchFn: opts.fetchFn,
    });
  }
}

export class CohereProvider extends KeyRotatingHttpProvider {
  readonly id = 'cohere';
  readonly name = 'Cohere v2';

  constructor(opts: ProviderOptions = {}) {
    super({
      keys: opts.keys ?? parseProviderKeys('COHERE_API_KEYS'),
      defaultModel: opts.model ?? 'command-r-08-2024',
      timeoutMs: opts.timeoutMs,
      cooldownMs: opts.cooldownMs,
      fetchFn: opts.fetchFn,
    });
  }

  protected async invokeApi(
    apiKey: string,
    request: LLMGenerateRequest,
    jsonMode: boolean
  ): Promise<{
    text: string;
    model: string;
    usage?: LLMGenerateResponse['usage'];
  }> {
    const model = request.model ?? this.defaultModel;
    const payload: Record<string, unknown> = {
      model,
      messages: request.messages,
      temperature: request.temperature ?? (jsonMode ? 0.15 : 0.4),
      max_tokens: request.maxTokens ?? 1400,
    };
    if (jsonMode) {
      payload.response_format = { type: 'json_object' };
    }

    const res = await this.fetchJsonWithTimeout('https://api.cohere.com/v2/chat', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      throw this.classifyHttpFailure(res.status, res.rawText);
    }

    const message = res.json.message as Record<string, unknown> | undefined;
    const contentArr = message?.content as Array<Record<string, unknown>> | undefined;
    const text = Array.isArray(contentArr)
      ? contentArr
          .map((part) => (typeof part.text === 'string' ? part.text : ''))
          .join('')
          .trim()
      : '';

    if (!text) {
      throw new LLMProviderError('cohere returned empty completion text', {
        providerId: this.id,
        statusCode: 502,
        retryable: true,
      });
    }

    const usageMeta = res.json.usage as Record<string, unknown> | undefined;
    const tokens = usageMeta?.tokens as Record<string, unknown> | undefined;
    const usage = tokens
      ? {
          promptTokens: typeof tokens.input_tokens === 'number' ? tokens.input_tokens : undefined,
          completionTokens:
            typeof tokens.output_tokens === 'number' ? tokens.output_tokens : undefined,
        }
      : undefined;

    return { text, model, usage };
  }
}

export class GoogleGeminiProvider extends KeyRotatingHttpProvider {
  readonly id = 'google';
  readonly name = 'Google Gemini / Vertex Express';

  constructor(opts: ProviderOptions = {}) {
    super({
      keys: opts.keys ?? parseProviderKeys('GOOGLE_API_KEYS'),
      defaultModel: opts.model ?? 'gemini-2.5-flash',
      timeoutMs: opts.timeoutMs,
      cooldownMs: opts.cooldownMs,
      fetchFn: opts.fetchFn,
    });
  }

  protected async invokeApi(
    apiKey: string,
    request: LLMGenerateRequest,
    jsonMode: boolean
  ): Promise<{
    text: string;
    model: string;
    usage?: LLMGenerateResponse['usage'];
  }> {
    const isVertexExpressKey = apiKey.startsWith('AQ.');
    const model = request.model ?? (isVertexExpressKey ? 'gemini-2.5-flash' : 'gemini-2.0-flash');

    const systemParts = request.messages
      .filter((m) => m.role === 'system')
      .map((m) => ({ text: m.content }));
    const contents = request.messages
      .filter((m) => m.role !== 'system')
      .map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }],
      }));

    const payload: Record<string, unknown> = {
      contents: contents.length > 0 ? contents : [{ role: 'user', parts: [{ text: 'Respond in JSON.' }] }],
      generationConfig: {
        temperature: request.temperature ?? (jsonMode ? 0.15 : 0.4),
        maxOutputTokens: request.maxTokens ?? 1400,
        ...(jsonMode ? { responseMimeType: 'application/json' } : {}),
      },
    };
    if (systemParts.length > 0) {
      payload.systemInstruction = { parts: systemParts };
    }

    const endpoint = isVertexExpressKey
      ? `https://aiplatform.googleapis.com/v1/publishers/google/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`
      : `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

    const res = await this.fetchJsonWithTimeout(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      throw this.classifyHttpFailure(res.status, res.rawText);
    }

    const candidates = res.json.candidates as Array<Record<string, unknown>> | undefined;
    const content = candidates?.[0]?.content as Record<string, unknown> | undefined;
    const parts = content?.parts as Array<Record<string, unknown>> | undefined;
    const text = Array.isArray(parts)
      ? parts
          .map((p) => (typeof p.text === 'string' ? p.text : ''))
          .join('')
          .trim()
      : '';

    if (!text) {
      throw new LLMProviderError('google returned empty completion text', {
        providerId: this.id,
        statusCode: 502,
        retryable: true,
      });
    }

    return { text, model };
  }
}

export class CloudflareProvider extends KeyRotatingHttpProvider {
  readonly id = 'cloudflare';
  readonly name = 'Cloudflare Workers AI';
  private accountId: string;

  constructor(opts: ProviderOptions & { accountId?: string } = {}) {
    super({
      keys: opts.keys ?? parseProviderKeys('CLOUDFLARE_API_KEYS'),
      defaultModel: opts.model ?? '@cf/meta/llama-3.1-8b-instruct',
      timeoutMs: opts.timeoutMs,
      cooldownMs: opts.cooldownMs,
      fetchFn: opts.fetchFn,
    });
    this.accountId = (opts.accountId ?? process.env.CLOUDFLARE_ACCOUNT_ID ?? '').trim();
  }

  protected async invokeApi(
    apiKey: string,
    request: LLMGenerateRequest,
    jsonMode: boolean
  ): Promise<{
    text: string;
    model: string;
    usage?: LLMGenerateResponse['usage'];
  }> {
    let accountId = this.accountId;
    if (!accountId) {
      const accRes = await this.fetchJsonWithTimeout('https://api.cloudflare.com/client/v4/accounts', {
        headers: { authorization: `Bearer ${apiKey}` },
      });
      if (!accRes.ok) {
        throw this.classifyHttpFailure(accRes.status, accRes.rawText);
      }
      const list = accRes.json.result as Array<Record<string, unknown>> | undefined;
      accountId = typeof list?.[0]?.id === 'string' ? list[0].id : '';
      if (!accountId) {
        throw new LLMProviderError(
          'cloudflare: CLOUDFLARE_ACCOUNT_ID is unset and token lists 0 accounts',
          {
            providerId: this.id,
            statusCode: 403,
            retryable: true,
            permanentKeyFailure: true,
          }
        );
      }
      this.accountId = accountId;
    }

    const model = request.model ?? this.defaultModel;
    const res = await this.fetchJsonWithTimeout(
      `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/run/${model}`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          messages: request.messages,
          max_tokens: request.maxTokens ?? 1400,
          temperature: request.temperature ?? (jsonMode ? 0.15 : 0.4),
        }),
      }
    );

    if (!res.ok) {
      throw this.classifyHttpFailure(res.status, res.rawText);
    }

    const resultObj = res.json.result as Record<string, unknown> | undefined;
    const text = typeof resultObj?.response === 'string' ? resultObj.response : '';
    if (!text.trim()) {
      throw new LLMProviderError('cloudflare returned empty response', {
        providerId: this.id,
        statusCode: 502,
        retryable: true,
      });
    }
    return { text, model };
  }
}

export type FallbackGenerator = (request: LLMStructuredRequest<unknown>) => unknown;

/**
 * Zero-network deterministic fallback provider so CI, offline tests, and rate-limited bursts never break.
 */
export class DeterministicFallbackProvider implements LLMProvider {
  readonly id = 'deterministic-fallback';
  readonly name = 'Deterministic Offline Fallback';

  private successCount = 0;
  private readonly customStructuredHandlers = new Map<string, FallbackGenerator>();

  registerStructuredHandler(schemaName: string, handler: FallbackGenerator): void {
    this.customStructuredHandlers.set(schemaName, handler);
  }

  async generateText(request: LLMGenerateRequest): Promise<LLMGenerateResponse> {
    const started = Date.now();
    const userMsg = [...request.messages].reverse().find((m) => m.role === 'user')?.content ?? '';
    this.successCount++;
    return {
      text: `Deterministic AI Broker analysis: processed request (${userMsg.slice(0, 120)}).`,
      providerId: this.id,
      model: 'brokerforge-deterministic-v1',
      latencyMs: Date.now() - started,
      usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
    };
  }

  async generateStructuredJSON<T>(
    request: LLMStructuredRequest<T>
  ): Promise<LLMStructuredResponse<T>> {
    const started = Date.now();
    const custom = this.customStructuredHandlers.get(request.schemaName);
    if (custom) {
      const data = request.schema.parse(custom(request as LLMStructuredRequest<unknown>));
      this.successCount++;
      return {
        text: JSON.stringify(data),
        data,
        providerId: this.id,
        model: 'brokerforge-deterministic-v1',
        latencyMs: Date.now() - started,
      };
    }

    throw new LLMProviderError(
      `No deterministic structured handler registered for schema "${request.schemaName}"`,
      {
        providerId: this.id,
        statusCode: 501,
        retryable: false,
      }
    );
  }

  async embedText(text: string): Promise<number[]> {
    return computeTextEmbedding128(text);
  }

  async embedTexts(texts: string[]): Promise<number[][]> {
    return texts.map((text) => computeTextEmbedding128(text));
  }

  async healthCheck(): Promise<LLMProviderHealth> {
    return {
      providerId: this.id,
      healthy: true,
      configuredKeys: 1,
      activeKeyIndex: 0,
      successCount: this.successCount,
      failureCount: 0,
      lastError: null,
      avgLatencyMs: 0,
    };
  }
}

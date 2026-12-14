import { ZodError } from 'zod';

export class HttpError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly details?: unknown;

  constructor(statusCode: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'HttpError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

export function formatErrorResponse(err: unknown): {
  statusCode: number;
  body: {
    error: string;
    code: string;
    statusCode: number;
    details?: unknown;
  };
} {
  if (err instanceof HttpError) {
    return {
      statusCode: err.statusCode,
      body: {
        error: err.message,
        code: err.code,
        statusCode: err.statusCode,
        ...(err.details !== undefined ? { details: err.details } : {}),
      },
    };
  }

  if (err instanceof ZodError) {
    return {
      statusCode: 400,
      body: {
        error: 'Request validation failed',
        code: 'VALIDATION_ERROR',
        statusCode: 400,
        details: err.flatten(),
      },
    };
  }

  const msg = err instanceof Error ? err.message : String(err);
  if (
    (err instanceof Error && err.name === 'LLMProviderError') ||
    msg.includes('All LLM providers failed')
  ) {
    return {
      statusCode: 503,
      body: {
        error: msg,
        code: 'LLM_UNAVAILABLE',
        statusCode: 503,
      },
    };
  }
  if (msg.includes('Insufficient CREDITS') || msg.includes('Insufficient USDC')) {
    return {
      statusCode: 402,
      body: {
        error: msg,
        code: 'INSUFFICIENT_BALANCE',
        statusCode: 402,
      },
    };
  }
  if (msg.includes('not found')) {
    return {
      statusCode: 404,
      body: {
        error: msg,
        code: 'NOT_FOUND',
        statusCode: 404,
      },
    };
  }

  return {
    statusCode: 500,
    body: {
      error: msg || 'Internal server error',
      code: 'INTERNAL_ERROR',
      statusCode: 500,
    },
  };
}

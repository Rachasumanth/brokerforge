import type { FastifyInstance } from 'fastify';
import { query } from '@brokerforge/db';
import { getLlmHealth, getLlmRouter } from '../services/aiBroker.js';
import { getEvmHealthStatus } from '../services/settlement.js';

export async function registerHealthRoutes(app: FastifyInstance): Promise<void> {
  app.get('/health', async (_request, reply) => {
    const started = Date.now();
    let postgresStatus: { ok: boolean; latencyMs: number; error?: string };
    try {
      const t0 = Date.now();
      await query('SELECT 1');
      postgresStatus = { ok: true, latencyMs: Date.now() - t0 };
    } catch (err) {
      postgresStatus = {
        ok: false,
        latencyMs: Date.now() - started,
        error: err instanceof Error ? err.message : String(err),
      };
    }

    const [llmProviders, evmStatus] = await Promise.all([
      getLlmHealth().catch(() => []),
      getEvmHealthStatus(),
    ]);

    const healthyRemoteLlmCount = llmProviders.filter(
      (p) => p.healthy && p.providerId !== 'deterministic-fallback'
    ).length;

    const ok = postgresStatus.ok;
    const statusCode = ok ? 200 : 503;

    return reply.code(statusCode).send({
      ok,
      service: '@brokerforge/api',
      timestamp: new Date().toISOString(),
      postgres: postgresStatus,
      llm: {
        healthyRemoteProviders: healthyRemoteLlmCount,
        fallbackAvailable: Boolean(getLlmRouter().getFallbackProvider()),
        providers: llmProviders,
      },
      evm: evmStatus,
    });
  });
}

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { HttpExecutor, runE2ESimulation } from '../services/simulation.js';

const RunSimBodySchema = z
  .object({
    domain: z.string().min(2).max(80).optional(),
    budgetUsd: z.number().min(100).max(50000).optional(),
    forceOffchain: z.boolean().optional(),
  })
  .optional();

export async function registerSimulatorRoutes(app: FastifyInstance): Promise<void> {
  app.post('/api/simulator/run', async (request, reply) => {
    const queryObj = (request.query ?? {}) as { stream?: string };
    const body = RunSimBodySchema.parse(request.body ?? {});
    const wantsStream =
      queryObj.stream === 'true' ||
      String(request.headers.accept || '').includes('text/event-stream');

    const executeInProcess: HttpExecutor = async (method, url, opts) => {
      const injected = await app.inject({
        method,
        url,
        headers: {
          ...(opts?.body !== undefined ? { 'content-type': 'application/json' } : {}),
          ...(opts?.headers ?? {}),
        },
        payload: opts?.body !== undefined ? JSON.stringify(opts.body) : undefined,
      });

      let parsedBody: Record<string, unknown> = {};
      try {
        parsedBody = JSON.parse(injected.body) as Record<string, unknown>;
      } catch {
        parsedBody = { raw: injected.body };
      }

      return {
        statusCode: injected.statusCode,
        body: parsedBody,
      };
    };

    if (wantsStream) {
      const reqOrigin = typeof request.headers.origin === 'string' ? request.headers.origin : '*';
      reply.raw.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'Access-Control-Allow-Origin': reqOrigin,
        'Access-Control-Allow-Credentials': 'true',
      });

      const sendSse = (event: string, data: unknown): void => {
        reply.raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      };

      try {
        const result = await runE2ESimulation({
          executeHttp: executeInProcess,
          domain: body?.domain,
          budgetUsd: body?.budgetUsd,
          forceOffchain: body?.forceOffchain,
          onEvent: (evt) => sendSse('step', evt),
        });
        sendSse('complete', result);
      } catch (err) {
        sendSse('error', {
          error: err instanceof Error ? err.message : String(err),
        });
      } finally {
        reply.raw.end();
      }
      return reply;
    }

    const result = await runE2ESimulation({
      executeHttp: executeInProcess,
      domain: body?.domain,
      budgetUsd: body?.budgetUsd,
      forceOffchain: body?.forceOffchain,
    });
    return result;
  });
}

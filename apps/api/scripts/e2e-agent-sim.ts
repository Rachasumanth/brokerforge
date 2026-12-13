import { closePool, runMigrations, seedDatabase } from '@brokerforge/db';
import { loadApiEnv } from '../src/config.js';
import { buildServer } from '../src/server.js';
import { HttpExecutor, runE2ESimulation } from '../src/services/simulation.js';

async function isApiReachable(baseUrl: string): Promise<boolean> {
  try {
    const res = await fetch(`${baseUrl}/health`);
    return res.ok;
  } catch {
    return false;
  }
}

async function main(): Promise<void> {
  loadApiEnv();
  await runMigrations();
  await seedDatabase();

  const configuredUrl = process.env.API_URL || 'http://127.0.0.1:4000';
  let baseUrl = configuredUrl;
  let ephemeralServer: Awaited<ReturnType<typeof buildServer>> | null = null;

  if (!(await isApiReachable(configuredUrl))) {
    ephemeralServer = await buildServer();
    const addr = await ephemeralServer.listen({ port: 0, host: '127.0.0.1' });
    baseUrl = addr;
    console.log(`[e2e-sim] Started ephemeral Fastify API at ${baseUrl}`);
  } else {
    console.log(`[e2e-sim] Targeting live Fastify API at ${baseUrl}`);
  }

  const executeHttp: HttpExecutor = async (method, path, opts) => {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        ...(opts?.body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(opts?.headers ?? {}),
      },
      body: opts?.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });

    const text = await res.text();
    let parsed: Record<string, unknown> = {};
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      parsed = { raw: text };
    }
    return {
      statusCode: res.status,
      body: parsed,
    };
  };

  try {
    const result = await runE2ESimulation({
      executeHttp,
      onEvent: (evt) => {
        console.log(
          `[${evt.step}] ${evt.stage} (${evt.status}): ${evt.message}`
        );
      },
    });

    console.log('\n=== E2E Simulation Summary ===');
    console.log(JSON.stringify(result.summary, null, 2));
    console.log('Provenance Certificate:', JSON.stringify(result.artifacts.provenance, null, 2));
  } finally {
    if (ephemeralServer) {
      await ephemeralServer.close();
    }
    await closePool();
  }
}

main().catch((err) => {
  console.error('[e2e-sim] FAILED:', err);
  process.exit(1);
});

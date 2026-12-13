import Fastify, { FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import swagger from '@fastify/swagger';
import { getConfig, loadApiEnv } from './config.js';
import { formatErrorResponse } from './errors.js';
import { registerAuthPlugin } from './plugins/auth.js';
import { registerActorRoutes } from './routes/actors.js';
import { registerBenchmarkRoutes } from './routes/benchmark.js';
import { registerBrokerRoutes } from './routes/broker.js';
import { registerBuyerRoutes } from './routes/buyer.js';
import { registerHealthRoutes } from './routes/health.js';
import { registerIdeaRoutes } from './routes/ideas.js';
import { registerJuryRoutes } from './routes/jury.js';
import { registerSimulatorRoutes } from './routes/simulator.js';
import { registerTaskRoutes } from './routes/tasks.js';

export async function buildServer(): Promise<FastifyInstance> {
  loadApiEnv();
  const config = getConfig();

  const app = Fastify({
    logger: process.env.NODE_ENV !== 'test',
  });

  await app.register(cors, {
    origin: (origin, cb) => {
      if (!origin) return cb(null, true);
      if (
        config.corsOrigins.includes('*') ||
        config.corsOrigins.includes(origin) ||
        origin.startsWith('http://localhost:') ||
        origin.startsWith('http://127.0.0.1:') ||
        origin.endsWith('.trycloudflare.com') ||
        origin.endsWith('.lhr.life') ||
        origin.endsWith('.loca.lt')
      ) {
        return cb(null, true);
      }
      return cb(null, false);
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'x-api-key',
      'x-actor-id',
      'x-admin-key',
    ],
  });

  await app.register(swagger, {
    openapi: {
      openapi: '3.0.3',
      info: {
        title: 'BrokerForge API',
        version: '0.1.0',
        description:
          'API-first, AI-governed software execution marketplace with clean-room micro-tasks, L1 jury & OSS proving ground, and EVM USDC escrow + ERC-721 provenance.',
      },
      servers: [{ url: `http://localhost:${config.port}` }],
      components: {
        securitySchemes: {
          ApiKeyAuth: { type: 'apiKey', in: 'header', name: 'x-api-key' },
          BearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
          ActorSwitchHeader: { type: 'apiKey', in: 'header', name: 'x-actor-id' },
        },
      },
    },
  });

  app.get('/openapi.json', async () => app.swagger());
  app.get('/docs', async () => app.swagger());

  app.setErrorHandler((err, _request, reply) => {
    const formatted = formatErrorResponse(err);
    if (formatted.statusCode >= 500) {
      app.log.error(err);
    }
    return reply.code(formatted.statusCode).send(formatted.body);
  });

  registerAuthPlugin(app);

  await registerHealthRoutes(app);
  await registerActorRoutes(app);
  await registerIdeaRoutes(app);
  await registerBuyerRoutes(app);
  await registerTaskRoutes(app);
  await registerJuryRoutes(app);
  await registerBenchmarkRoutes(app);
  await registerBrokerRoutes(app);
  await registerSimulatorRoutes(app);

  return app;
}

import type { FastifyInstance } from 'fastify';
import { BenchmarkRequestSchema } from '@brokerforge/shared';
import { brokerGenerateComparisonBenchmark } from '../services/aiBroker.js';

export async function registerBenchmarkRoutes(app: FastifyInstance): Promise<void> {
  app.post('/api/benchmark/compare', async (request) => {
    const body = BenchmarkRequestSchema.parse(request.body ?? {});
    const benchmark = await brokerGenerateComparisonBenchmark(body);
    return benchmark;
  });
}

import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import { SEED_IDS, loadMonorepoEnv } from '@brokerforge/db';

let extraEnvLoaded = false;

export function loadApiEnv(): void {
  loadMonorepoEnv();
  if (extraEnvLoaded) return;
  extraEnvLoaded = true;

  const candidates = [
    path.resolve(process.cwd(), '.env'),
    path.resolve(process.cwd(), '.env.contracts'),
    path.resolve(process.cwd(), '../.env'),
    path.resolve(process.cwd(), '../.env.contracts'),
    path.resolve(process.cwd(), '../../.env'),
    path.resolve(process.cwd(), '../../.env.contracts'),
  ];

  for (const filePath of candidates) {
    if (fs.existsSync(filePath)) {
      dotenv.config({ path: filePath, override: false });
    }
  }
}

export interface ApiConfig {
  port: number;
  host: string;
  corsOrigins: string[];
  evmEnabled: boolean;
  jwtSecret: string;
  adminKey: string;
  discoveryFeeCredits: number;
  juryQuorum: number;
  treasuryActorId: string;
}

export function getConfig(): ApiConfig {
  loadApiEnv();
  const rawOrigins = process.env.CORS_ORIGIN || 'http://localhost:3000,http://127.0.0.1:3000';
  return {
    port: Number(process.env.API_PORT || process.env.PORT || 4000),
    host: process.env.API_HOST || '0.0.0.0',
    corsOrigins: rawOrigins
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    evmEnabled: process.env.EVM_ENABLED !== 'false',
    jwtSecret:
      process.env.JWT_SECRET ||
      process.env.BROKERFORGE_ADMIN_KEY ||
      'brokerforge-dev-jwt-secret-change-in-prod',
    adminKey: process.env.BROKERFORGE_ADMIN_KEY || '',
    discoveryFeeCredits: Math.max(0, Number(process.env.DISCOVERY_FEE_CREDITS ?? 5)),
    juryQuorum: Math.max(1, Number(process.env.JURY_QUORUM ?? 3)),
    treasuryActorId: SEED_IDS.actors.platformTreasury,
  };
}

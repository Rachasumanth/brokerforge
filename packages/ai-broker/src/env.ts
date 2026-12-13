import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';

let envLoaded = false;

/**
 * Loads the monorepo root `.env` file without overriding variables already present in `process.env`.
 */
export function loadBrokerEnv(forceReload = false): void {
  if (envLoaded && !forceReload) return;
  envLoaded = true;

  const candidates = [
    path.resolve(process.cwd(), '.env'),
    path.resolve(process.cwd(), '../.env'),
    path.resolve(process.cwd(), '../../.env'),
    path.resolve(process.cwd(), '../../../.env'),
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      dotenv.config({ path: candidate, override: false });
      return;
    }
  }
}

/**
 * Parses comma-separated API keys from an environment variable, ignoring placeholders.
 */
export function parseProviderKeys(envVarName: string, env: NodeJS.ProcessEnv = process.env): string[] {
  const raw = env[envVarName] ?? '';
  return raw
    .split(',')
    .map((item) => item.trim())
    .filter((item) => {
      if (!item) return false;
      const lower = item.toLowerCase();
      return (
        !lower.startsWith('your_') &&
        !lower.startsWith('replace_with_') &&
        lower !== 'changeme' &&
        lower !== 'placeholder'
      );
    });
}

/**
 * Redacts known secret strings from error/diagnostic messages before returning or logging them.
 */
export function redactSecrets(message: string, secrets: string[]): string {
  let sanitized = message;
  for (const secret of secrets) {
    if (secret && secret.length >= 6) {
      sanitized = sanitized.split(secret).join('***REDACTED***');
    }
  }
  return sanitized;
}

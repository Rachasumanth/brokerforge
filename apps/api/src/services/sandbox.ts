import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import {
  SandboxArtifactTestInput,
  SandboxCheckInput,
  SandboxCheckResult,
  SandboxProvider,
  TaskKind,
} from '@brokerforge/shared';

const DEFAULT_TIMEOUT_MS = 5000;
const MAX_STORED_RUNS = 200;
const MAX_LOG_LINES_PER_RUN = 400;
const MAX_OUTPUT_BYTES = 128 * 1024;
const SANDBOX_COUNTS_PREFIX = '__SANDBOX_COUNTS__=';

export interface SandboxTestResults {
  runId: string;
  passed: number;
  failed: number;
  exitCode: number;
  durationMs: number;
  compilerErrors: number;
  securityViolations: string[];
  domainErrors: string[];
  checks: string[];
  verifiedBySandbox: true;
}

export interface SandboxDetailedResult extends SandboxCheckResult {
  testResults: SandboxTestResults;
  securityViolation: boolean;
}

export interface ExtendedSandboxArtifactTestInput extends SandboxArtifactTestInput {
  taskKind?: TaskKind;
  timeoutMs?: number;
}

const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/;
const API_KEY_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  { label: 'BrokerForge API key (bf_*)', regex: /\bbf_[A-Za-z0-9_-]{8,}\b/ },
  { label: 'Secret API key (sk-*)', regex: /\bsk-[A-Za-z0-9_-]{12,}\b/ },
  { label: 'Stripe/Service key (sk_live_/sk_test_)', regex: /\bsk_(?:live|test)_[A-Za-z0-9]{10,}\b/ },
  { label: 'Groq API key (gsk_*)', regex: /\bgsk_[A-Za-z0-9_-]{12,}\b/ },
  { label: 'GitHub token (ghp_*)', regex: /\bghp_[A-Za-z0-9]{20,}\b/ },
  { label: 'Google API key (AIza*)', regex: /\bAIza[0-9A-Za-z_-]{20,}\b/ },
];

const PRIVATE_KEY_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  { label: 'PEM private key block', regex: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/i },
  { label: '64-hex EVM private key literal', regex: /\b0x[a-fA-F0-9]{64}\b/ },
  {
    label: 'Assigned private/secret key hex',
    regex: /(?:private_?key|secret_?key|signing_?key)\s*[:=]\s*['"`]?(?:0x)?[a-fA-F0-9]{64}\b/i,
  },
];

const DANGEROUS_CODE_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  {
    label: 'Forbidden Node module import (child_process/fs/net/http/https/tls/dgram)',
    regex:
      /(?:from\s+|import\s+|require\s*\(\s*|import\s*\(\s*)['"](?:node:)?(?:child_process|fs(?:\/promises)?|net|https?|http2|tls|dgram)['"]/,
  },
  {
    label: 'Forbidden child_process reference',
    regex: /\b(?:node:)?child_process\b/,
  },
  {
    label: 'Forbidden filesystem API usage (fs.*)',
    regex:
      /\bfs\.(?:readFile|writeFile|appendFile|readdir|unlink|rm|rmdir|mkdir|stat|lstat|access|existsSync|createReadStream|createWriteStream)\b/,
  },
  {
    label: 'Forbidden process.env access',
    regex: /\bprocess\s*(?:\.\s*env|\[\s*['"]env['"]\s*\]|\.\s*binding|\.\s*dlopen)\b/,
  },
  {
    label: 'Forbidden dynamic eval()',
    regex: /\beval\s*\(/,
  },
  {
    label: 'Forbidden new Function()',
    regex: /\bnew\s+Function\s*\(/,
  },
];

const PII_FIELD_NAME_RE =
  /^(email|e_mail|ssn|social_security|social_security_number|passport|passport_number|phone|phone_number|mobile|home_address|street_address|dob|date_of_birth|password|passwd|secret|api_key|credit_card|card_number|cvv|iban)$/i;

const DESTRUCTIVE_SQL_RE =
  /\b(DROP|DELETE|TRUNCATE|ALTER|UPDATE|INSERT|GRANT|REVOKE|CREATE|REPLACE|ATTACH|COPY)\b/i;

const requireFromHere = createRequire(import.meta.url);

function resolveTypesNodeRoot(): string | null {
  try {
    const pkgPath = requireFromHere.resolve('@types/node/package.json');
    return path.dirname(path.dirname(pkgPath));
  } catch {
    return null;
  }
}

function sanitizeRunId(runId: string): string {
  const cleaned = runId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
  return cleaned || crypto.randomBytes(6).toString('hex');
}

function validateSafeRelativePath(rawPath: string): { ok: true; normalized: string } | { ok: false; reason: string } {
  if (!rawPath || typeof rawPath !== 'string') {
    return { ok: false, reason: 'Empty or non-string file path' };
  }
  if (rawPath.includes('\0')) {
    return { ok: false, reason: `Null byte in file path "${rawPath}"` };
  }
  const normalized = rawPath.replace(/\\/g, '/').replace(/^\.\//, '');
  if (
    !normalized ||
    normalized.startsWith('/') ||
    normalized.startsWith('~') ||
    path.isAbsolute(normalized) ||
    /^[a-zA-Z]:/.test(normalized)
  ) {
    return { ok: false, reason: `Absolute or home path rejected: "${rawPath}"` };
  }
  const segments = normalized.split('/');
  if (segments.some((seg) => seg === '..' || seg === '')) {
    return { ok: false, reason: `Path traversal segment rejected: "${rawPath}"` };
  }
  return { ok: true, normalized };
}

function scanTextForLeaks(text: string, location: string, violations: string[]): void {
  if (EMAIL_RE.test(text)) {
    violations.push(`Email leak detected in ${location}`);
  }
  for (const pat of API_KEY_PATTERNS) {
    if (pat.regex.test(text)) {
      violations.push(`${pat.label} detected in ${location}`);
    }
  }
  for (const pat of PRIVATE_KEY_PATTERNS) {
    if (pat.regex.test(text)) {
      violations.push(`${pat.label} detected in ${location}`);
    }
  }
}

function scanCodeForDangerousCapabilities(code: string, filePath: string, violations: string[]): void {
  for (const pat of DANGEROUS_CODE_PATTERNS) {
    if (pat.regex.test(code)) {
      violations.push(`${pat.label} in code file "${filePath}"`);
    }
  }
}

function scanArtifactValue(value: unknown, jsonPath: string, violations: string[]): void {
  if (typeof value === 'string') {
    scanTextForLeaks(value, jsonPath, violations);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, idx) => scanArtifactValue(item, `${jsonPath}[${idx}]`, violations));
    return;
  }
  if (value && typeof value === 'object') {
    for (const [key, val] of Object.entries(value)) {
      scanTextForLeaks(key, `${jsonPath}.${key}`, violations);
      scanArtifactValue(val, `${jsonPath}.${key}`, violations);
    }
  }
}

function isStringRecord(val: unknown): val is Record<string, string> {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return false;
  const entries = Object.entries(val);
  return entries.every(([, v]) => typeof v === 'string');
}

function isTestFilename(filePath: string): boolean {
  return /\.(test|spec)\.(ts|mts|cts|js|mjs|cjs)$/i.test(filePath);
}

function isTypeScriptFilename(filePath: string): boolean {
  return /\.(ts|mts|tsx)$/i.test(filePath) && !filePath.endsWith('.d.ts');
}

function isJavaScriptFilename(filePath: string): boolean {
  return /\.(js|mjs|cjs)$/i.test(filePath);
}

function buildVitestShimDts(): string {
  return [
    "declare module 'vitest' {",
    '  export function describe(name: string, fn: () => void): void;',
    '  export function it(name: string, fn: () => void | Promise<void>): void;',
    '  export function test(name: string, fn: () => void | Promise<void>): void;',
    '  export function beforeAll(fn: () => void | Promise<void>): void;',
    '  export function afterAll(fn: () => void | Promise<void>): void;',
    '  export function beforeEach(fn: () => void | Promise<void>): void;',
    '  export function afterEach(fn: () => void | Promise<void>): void;',
    '  export interface ExpectChain {',
    '    not: ExpectChain;',
    '    resolves: ExpectChain;',
    '    rejects: ExpectChain;',
    '    toBe(expected: unknown): void;',
    '    toEqual(expected: unknown): void;',
    '    toStrictEqual(expected: unknown): void;',
    '    toBeTruthy(): void;',
    '    toBeFalsy(): void;',
    '    toBeNull(): void;',
    '    toBeUndefined(): void;',
    '    toBeDefined(): void;',
    '    toBeNaN(): void;',
    '    toBeGreaterThan(n: number): void;',
    '    toBeGreaterThanOrEqual(n: number): void;',
    '    toBeLessThan(n: number): void;',
    '    toBeLessThanOrEqual(n: number): void;',
    '    toBeCloseTo(n: number, numDigits?: number): void;',
    '    toContain(item: unknown): void;',
    '    toHaveLength(length: number): void;',
    '    toMatch(pattern: RegExp | string): void;',
    '    toMatchObject(obj: Record<string, unknown>): void;',
    '    toHaveProperty(keyPath: string | string[], value?: unknown): void;',
    '    toBeInstanceOf(ctor: unknown): void;',
    '    toThrow(expected?: string | RegExp): void;',
    '  }',
    '  export const expect: (actual: unknown) => ExpectChain;',
    '}',
    '',
  ].join('\n');
}

function buildVitestShimMjs(): string {
  return `import { isDeepStrictEqual } from 'node:util';

const suiteStack = [];
const beforeAllHooks = [];
const afterAllHooks = [];
const registeredTests = [];

export function describe(name, fn) {
  const beforeEachFns = [];
  const afterEachFns = [];
  suiteStack.push({ name: String(name), beforeEachFns, afterEachFns });
  try {
    fn();
  } finally {
    suiteStack.pop();
  }
}

function registerTest(name, fn) {
  const prefix = suiteStack.map((s) => s.name).join(' > ');
  const fullName = prefix ? \`\${prefix} > \${name}\` : String(name);
  const beforeEachFns = suiteStack.flatMap((s) => s.beforeEachFns);
  const afterEachFns = [...suiteStack].reverse().flatMap((s) => s.afterEachFns);
  registeredTests.push({ name: fullName, fn, beforeEachFns, afterEachFns });
}

export function it(name, fn) {
  registerTest(name, fn);
}

export function test(name, fn) {
  registerTest(name, fn);
}

export function beforeAll(fn) {
  beforeAllHooks.push(fn);
}

export function afterAll(fn) {
  afterAllHooks.push(fn);
}

export function beforeEach(fn) {
  const current = suiteStack[suiteStack.length - 1];
  if (current) current.beforeEachFns.push(fn);
}

export function afterEach(fn) {
  const current = suiteStack[suiteStack.length - 1];
  if (current) current.afterEachFns.push(fn);
}

function formatVal(v) {
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

function makeMatchers(actual, negated = false) {
  const assertCond = (pass, message) => {
    const ok = negated ? !pass : pass;
    if (!ok) {
      throw new Error(negated ? \`Expected NOT: \${message}\` : message);
    }
  };

  return {
    get not() {
      return makeMatchers(actual, !negated);
    },
    get resolves() {
      return new Proxy({}, {
        get(_target, prop) {
          return async (...args) => {
            const val = await Promise.resolve(actual);
            return makeMatchers(val, negated)[prop](...args);
          };
        },
      });
    },
    get rejects() {
      return {
        toThrow: async (expected) => {
          let threw = false;
          let caught;
          try {
            await Promise.resolve(actual);
          } catch (err) {
            threw = true;
            caught = err;
          }
          assertCond(threw, 'Expected promise to reject, but it resolved');
          if (expected !== undefined && threw) {
            const msg = caught instanceof Error ? caught.message : String(caught);
            const matched = expected instanceof RegExp ? expected.test(msg) : msg.includes(String(expected));
            assertCond(matched, \`Expected rejection "\${msg}" to match \${String(expected)}\`);
          }
        },
      };
    },
    toBe(expected) {
      assertCond(Object.is(actual, expected), \`Expected \${formatVal(actual)} to be \${formatVal(expected)}\`);
    },
    toEqual(expected) {
      assertCond(isDeepStrictEqual(actual, expected), \`Expected \${formatVal(actual)} to equal \${formatVal(expected)}\`);
    },
    toStrictEqual(expected) {
      assertCond(isDeepStrictEqual(actual, expected), \`Expected \${formatVal(actual)} to strictly equal \${formatVal(expected)}\`);
    },
    toBeTruthy() {
      assertCond(Boolean(actual), \`Expected \${formatVal(actual)} to be truthy\`);
    },
    toBeFalsy() {
      assertCond(!actual, \`Expected \${formatVal(actual)} to be falsy\`);
    },
    toBeNull() {
      assertCond(actual === null, \`Expected \${formatVal(actual)} to be null\`);
    },
    toBeUndefined() {
      assertCond(actual === undefined, \`Expected \${formatVal(actual)} to be undefined\`);
    },
    toBeDefined() {
      assertCond(actual !== undefined, 'Expected value to be defined');
    },
    toBeNaN() {
      assertCond(Number.isNaN(actual), \`Expected \${formatVal(actual)} to be NaN\`);
    },
    toBeGreaterThan(n) {
      assertCond(typeof actual === 'number' && actual > n, \`Expected \${actual} > \${n}\`);
    },
    toBeGreaterThanOrEqual(n) {
      assertCond(typeof actual === 'number' && actual >= n, \`Expected \${actual} >= \${n}\`);
    },
    toBeLessThan(n) {
      assertCond(typeof actual === 'number' && actual < n, \`Expected \${actual} < \${n}\`);
    },
    toBeLessThanOrEqual(n) {
      assertCond(typeof actual === 'number' && actual <= n, \`Expected \${actual} <= \${n}\`);
    },
    toBeCloseTo(n, digits = 2) {
      const diff = Math.abs(Number(actual) - n);
      const tol = Math.pow(10, -digits) / 2;
      assertCond(diff < tol, \`Expected \${actual} to be close to \${n}\`);
    },
    toContain(item) {
      const ok =
        typeof actual === 'string'
          ? actual.includes(String(item))
          : Array.isArray(actual)
            ? actual.some((el) => isDeepStrictEqual(el, item))
            : false;
      assertCond(ok, \`Expected \${formatVal(actual)} to contain \${formatVal(item)}\`);
    },
    toHaveLength(len) {
      const actualLen = actual && typeof actual.length === 'number' ? actual.length : -1;
      assertCond(actualLen === len, \`Expected length \${actualLen} to be \${len}\`);
    },
    toMatch(pattern) {
      const s = String(actual);
      const ok = pattern instanceof RegExp ? pattern.test(s) : s.includes(String(pattern));
      assertCond(ok, \`Expected "\${s}" to match \${String(pattern)}\`);
    },
    toMatchObject(subset) {
      const matches = (a, b) => {
        if (!a || typeof a !== 'object' || !b || typeof b !== 'object') return isDeepStrictEqual(a, b);
        for (const [k, v] of Object.entries(b)) {
          if (!(k in a)) return false;
          if (v && typeof v === 'object' && !Array.isArray(v)) {
            if (!matches(a[k], v)) return false;
          } else if (!isDeepStrictEqual(a[k], v)) {
            return false;
          }
        }
        return true;
      };
      assertCond(matches(actual, subset), \`Expected \${formatVal(actual)} to match object \${formatVal(subset)}\`);
    },
    toHaveProperty(keyPath, expectedVal) {
      const parts = Array.isArray(keyPath) ? keyPath : String(keyPath).split('.');
      let cur = actual;
      let exists = cur != null;
      for (const p of parts) {
        if (cur == null || (typeof cur !== 'object' && typeof cur !== 'function') || !(p in cur)) {
          exists = false;
          break;
        }
        cur = cur[p];
      }
      if (arguments.length >= 2) {
        assertCond(exists && isDeepStrictEqual(cur, expectedVal), \`Expected property \${keyPath} to equal \${formatVal(expectedVal)}\`);
      } else {
        assertCond(exists, \`Expected property \${keyPath} to exist\`);
      }
    },
    toBeInstanceOf(ctor) {
      assertCond(actual instanceof ctor, \`Expected value to be instance of \${ctor?.name ?? 'constructor'}\`);
    },
    toThrow(expected) {
      if (typeof actual !== 'function') {
        throw new Error('expect(fn).toThrow() requires a function');
      }
      let threw = false;
      let caught;
      try {
        actual();
      } catch (err) {
        threw = true;
        caught = err;
      }
      assertCond(threw, 'Expected function to throw');
      if (expected !== undefined && threw) {
        const msg = caught instanceof Error ? caught.message : String(caught);
        const matched = expected instanceof RegExp ? expected.test(msg) : msg.includes(String(expected));
        assertCond(matched, \`Expected error "\${msg}" to match \${String(expected)}\`);
      }
    },
  };
}

export function expect(actual) {
  return makeMatchers(actual, false);
}

export async function __runAllRegisteredTests() {
  let passed = 0;
  let failed = 0;
  for (const hook of beforeAllHooks) {
    await hook();
  }
  for (const t of registeredTests) {
    try {
      for (const bh of t.beforeEachFns) await bh();
      await t.fn();
      for (const ah of t.afterEachFns) await ah();
      passed++;
      console.log(\`[vitest-shim] PASS \${t.name}\`);
    } catch (err) {
      failed++;
      const msg = err instanceof Error ? err.message : String(err);
      console.error(\`[vitest-shim] FAIL \${t.name}: \${msg}\`);
    }
  }
  for (const hook of afterAllHooks) {
    await hook();
  }
  return { passed, failed, total: registeredTests.length };
}
`;
}

function rewriteEsmImports(
  code: string,
  currentMjsRelPath: string,
  transpiledMjsSet: Set<string>,
  vitestShimFileUrl: string
): string {
  const currentDir = path.posix.dirname(currentMjsRelPath);

  const rewriteSpecifier = (specifier: string): string => {
    if (specifier === 'vitest') {
      return vitestShimFileUrl;
    }
    if (!specifier.startsWith('./') && !specifier.startsWith('../')) {
      return specifier;
    }

    const joined = path.posix.normalize(path.posix.join(currentDir, specifier));
    const stripped = joined.replace(/\.(mjs|js|mts|ts)$/, '');
    if (transpiledMjsSet.has(`${stripped}.mjs`)) {
      const rel = path.posix.relative(currentDir, `${stripped}.mjs`);
      return rel.startsWith('.') ? rel : `./${rel}`;
    }
    if (transpiledMjsSet.has(`${stripped}/index.mjs`)) {
      const rel = path.posix.relative(currentDir, `${stripped}/index.mjs`);
      return rel.startsWith('.') ? rel : `./${rel}`;
    }
    return specifier;
  };

  return code
    .replace(
      /(from\s+)(['"])(vitest|\.{1,2}\/[^'"]+)\2/g,
      (_match, prefix: string, quote: string, spec: string) =>
        `${prefix}${quote}${rewriteSpecifier(spec)}${quote}`
    )
    .replace(
      /(import\s*\(\s*)(['"])(vitest|\.{1,2}\/[^'"]+)\2(\s*\))/g,
      (_match, prefix: string, quote: string, spec: string, suffix: string) =>
        `${prefix}${quote}${rewriteSpecifier(spec)}${quote}${suffix}`
    )
    .replace(
      /(^\s*import\s+)(['"])(vitest|\.{1,2}\/[^'"]+)\2/gm,
      (_match, prefix: string, quote: string, spec: string) =>
        `${prefix}${quote}${rewriteSpecifier(spec)}${quote}`
    );
}

function runIsolatedNodeScript(
  runnerPath: string,
  cwd: string,
  timeoutMs: number
): Promise<{
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  durationMs: number;
}> {
  return new Promise((resolve) => {
    const started = Date.now();
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;

    const child = spawn(process.execPath, [runnerPath], {
      cwd,
      env: {
        PATH: process.env.PATH ?? '',
        NODE_ENV: 'sandbox',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => {
      if (stdout.length < MAX_OUTPUT_BYTES) {
        stdout += chunk.toString('utf8');
      }
    });

    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < MAX_OUTPUT_BYTES) {
        stderr += chunk.toString('utf8');
      }
    });

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        exitCode: 1,
        stdout,
        stderr: `${stderr}\n${err.message}`.trim(),
        timedOut,
        durationMs: Date.now() - started,
      });
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        exitCode: timedOut ? 124 : code ?? 1,
        stdout,
        stderr,
        timedOut,
        durationMs: Date.now() - started,
      });
    });
  });
}

function validateAnalyticsArtifact(artifact: Record<string, unknown>): {
  errors: string[];
  checks: string[];
} {
  const errors: string[] = [];
  const checks: string[] = [];

  const eventSchema = artifact.eventSchema;
  if (!Array.isArray(eventSchema) || eventSchema.length === 0) {
    errors.push('analytics.eventSchema must be a non-empty array of event definitions');
  } else {
    let piiFound = false;
    for (let i = 0; i < eventSchema.length; i++) {
      const ev = eventSchema[i];
      if (!ev || typeof ev !== 'object' || Array.isArray(ev)) {
        errors.push(`analytics.eventSchema[${i}] must be a structured object`);
        continue;
      }
      const evObj = ev as Record<string, unknown>;
      const eventName =
        typeof evObj.eventName === 'string'
          ? evObj.eventName
          : typeof evObj.name === 'string'
            ? evObj.name
            : '';
      if (!eventName.trim()) {
        errors.push(`analytics.eventSchema[${i}] missing eventName/name`);
      }
      if (evObj.piiAllowed === true) {
        piiFound = true;
        errors.push(`analytics.eventSchema[${i}] (${eventName || 'unnamed'}) sets piiAllowed=true`);
      }
      const props = evObj.properties;
      if (props && typeof props === 'object' && !Array.isArray(props)) {
        for (const propName of Object.keys(props)) {
          if (PII_FIELD_NAME_RE.test(propName)) {
            piiFound = true;
            errors.push(`PII field "${propName}" disallowed in analytics.eventSchema[${i}]`);
          }
        }
      } else if (props !== undefined) {
        errors.push(`analytics.eventSchema[${i}].properties must be a field map object`);
      }
    }
    if (!piiFound && errors.length === 0) {
      checks.push(`Validated ${eventSchema.length} zero-PII analytics event definition(s)`);
    }
  }

  const rawSql = artifact.sqlKpis;
  const sqlList = Array.isArray(rawSql)
    ? rawSql
    : typeof rawSql === 'string'
      ? [rawSql]
      : [];
  if (sqlList.length === 0) {
    errors.push('analytics.sqlKpis must be a non-empty array of SELECT/WITH KPI queries');
  } else {
    let validSqlCount = 0;
    for (let i = 0; i < sqlList.length; i++) {
      const q = sqlList[i];
      if (typeof q !== 'string' || !q.trim()) {
        errors.push(`analytics.sqlKpis[${i}] must be a non-empty SQL string`);
        continue;
      }
      const cleaned = q.replace(/\/\*[\s\S]*?\*\/|--[^\n]*/g, '').trim();
      if (!/^(SELECT|WITH)\b/i.test(cleaned)) {
        errors.push(`analytics.sqlKpis[${i}] must begin with SELECT or WITH`);
        continue;
      }
      if (DESTRUCTIVE_SQL_RE.test(cleaned)) {
        errors.push(`analytics.sqlKpis[${i}] contains destructive/DDL SQL keywords`);
        continue;
      }
      validSqlCount++;
    }
    if (validSqlCount === sqlList.length) {
      checks.push(`Validated ${validSqlCount} read-only SELECT/WITH SQL KPI query(ies)`);
    }
  }

  const thresholds = artifact.alertThresholds;
  if (!thresholds || typeof thresholds !== 'object' || Array.isArray(thresholds)) {
    errors.push('analytics.alertThresholds must be a non-empty object with numeric thresholds');
  } else {
    const entries = Object.entries(thresholds);
    if (entries.length === 0) {
      errors.push('analytics.alertThresholds must define at least one numeric threshold');
    } else {
      let numericCount = 0;
      const inspectThresholds = (obj: Record<string, unknown>, prefix: string) => {
        for (const [k, v] of Object.entries(obj)) {
          if (typeof v === 'number') {
            if (!Number.isFinite(v)) {
              errors.push(`analytics.alertThresholds.${prefix}${k} is not a finite number`);
            } else {
              numericCount++;
            }
          } else if (v && typeof v === 'object' && !Array.isArray(v)) {
            inspectThresholds(v as Record<string, unknown>, `${prefix}${k}.`);
          } else {
            errors.push(
              `analytics.alertThresholds.${prefix}${k} must be numeric (got ${typeof v})`
            );
          }
        }
      };
      inspectThresholds(thresholds as Record<string, unknown>, '');
      if (numericCount > 0 && errors.length === 0) {
        checks.push(`Validated ${numericCount} numeric SLO alert threshold(s)`);
      }
    }
  }

  return { errors, checks };
}

function validateMarketingArtifact(artifact: Record<string, unknown>): {
  errors: string[];
  checks: string[];
} {
  const errors: string[] = [];
  const checks: string[] = [];

  const copy = artifact.landingCopyMarkdown;
  if (typeof copy !== 'string' || copy.trim().length < 60) {
    errors.push('marketing.landingCopyMarkdown must be at least 60 characters of substantive copy');
  } else if (/\blorem\s+ipsum\b/i.test(copy)) {
    errors.push('marketing.landingCopyMarkdown contains placeholder "lorem ipsum" text');
  } else {
    checks.push(`Validated landingCopyMarkdown (${copy.trim().length} chars, zero placeholder copy)`);
  }

  const curlRaw = artifact.quickstartCurl;
  const curlList = Array.isArray(curlRaw)
    ? curlRaw
    : typeof curlRaw === 'string'
      ? [curlRaw]
      : [];
  const validCurls = curlList.filter(
    (entry) =>
      typeof entry === 'string' &&
      /\bcurl\b/i.test(entry) &&
      /(?:https?:\/\/|--url\s)/i.test(entry)
  );
  if (curlList.length === 0 || validCurls.length === 0) {
    errors.push('marketing.quickstartCurl must include at least one valid curl command with http(s) URL');
  } else {
    checks.push(`Validated ${validCurls.length} quickstartCurl command(s)`);
  }

  return { errors, checks };
}

function validateTestVectors(rawVectors: unknown): {
  passed: number;
  failed: number;
  errors: string[];
  checks: string[];
} {
  if (!Array.isArray(rawVectors) || rawVectors.length === 0) {
    return {
      passed: 0,
      failed: 1,
      errors: ['qa.testVectors must be a non-empty array of structured test vectors'],
      checks: [],
    };
  }
  const errors: string[] = [];
  let passed = 0;
  let failed = 0;
  for (let i = 0; i < rawVectors.length; i++) {
    const item = rawVectors[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      failed++;
      errors.push(`qa.testVectors[${i}] must be a structured object`);
      continue;
    }
    const obj = item as Record<string, unknown>;
    const hasSubstance = Object.values(obj).some(
      (v) => (typeof v === 'string' && v.trim().length > 0) || (typeof v === 'object' && v !== null)
    );
    if (!hasSubstance) {
      failed++;
      errors.push(`qa.testVectors[${i}] is empty`);
      continue;
    }
    if (obj.status === 'failed' || obj.passed === false) {
      failed++;
      errors.push(`qa.testVectors[${i}] reported failed status`);
    } else {
      passed++;
    }
  }
  return {
    passed,
    failed,
    errors,
    checks: passed > 0 ? [`Validated ${passed} structured QA test vector(s)`] : [],
  };
}

export class NodeSandboxProvider implements SandboxProvider {
  private readonly runLogs = new Map<string, string[]>();

  private storeLogs(runId: string, logs: string[]): void {
    const bounded = logs.slice(0, MAX_LOG_LINES_PER_RUN);
    this.runLogs.set(runId, bounded);
    while (this.runLogs.size > MAX_STORED_RUNS) {
      const oldest = this.runLogs.keys().next().value;
      if (!oldest) break;
      this.runLogs.delete(oldest);
    }
  }

  async getRunLogs(runId: string): Promise<string[]> {
    return [...(this.runLogs.get(runId) ?? [])];
  }

  async runCheck(input: SandboxCheckInput): Promise<SandboxCheckResult> {
    return this.executeCodeFiles({
      runId: input.runId,
      files: input.files,
      testFileNames: new Set(Object.keys(input.files).filter(isTestFilename)),
      language: input.language,
      timeoutMs: input.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      extraArtifactViolations: [],
    });
  }

  async executeArtifactTest(input: ExtendedSandboxArtifactTestInput): Promise<SandboxDetailedResult> {
    const started = Date.now();
    const runId = `sbx-${sanitizeRunId(input.submissionId || input.taskId || crypto.randomUUID())}-${crypto.randomBytes(3).toString('hex')}`;
    const artifact = input.deliverableArtifact ?? {};
    const logs: string[] = [
      `[sandbox:${runId}] Starting isolated verification for task ${input.taskId}`,
    ];

    const securityViolations: string[] = [];
    scanArtifactValue(artifact, 'deliverableArtifact', securityViolations);

    const mergedFiles: Record<string, string> = {};
    const testFileNames = new Set<string>();

    if (artifact.files !== undefined) {
      if (!isStringRecord(artifact.files)) {
        const msg = 'deliverableArtifact.files must be an object mapping file paths to source strings';
        logs.push(`[sandbox] ERROR: ${msg}`);
        const durationMs = Date.now() - started;
        this.storeLogs(runId, logs);
        return this.buildFailureResult(runId, durationMs, logs, msg, {
          passed: 0,
          failed: 1,
          compilerErrors: 0,
          securityViolations,
          domainErrors: [msg],
          checks: [],
        });
      }
      for (const [filePath, content] of Object.entries(artifact.files)) {
        mergedFiles[filePath] = content;
        if (isTestFilename(filePath)) {
          testFileNames.add(filePath.replace(/\\/g, '/').replace(/^\.\//, ''));
        }
      }
    }

    if (artifact.testFiles !== undefined) {
      if (!isStringRecord(artifact.testFiles)) {
        const msg = 'deliverableArtifact.testFiles must be an object mapping file paths to test source strings';
        logs.push(`[sandbox] ERROR: ${msg}`);
        const durationMs = Date.now() - started;
        this.storeLogs(runId, logs);
        return this.buildFailureResult(runId, durationMs, logs, msg, {
          passed: 0,
          failed: 1,
          compilerErrors: 0,
          securityViolations,
          domainErrors: [msg],
          checks: [],
        });
      }
      for (const [filePath, content] of Object.entries(artifact.testFiles)) {
        mergedFiles[filePath] = content;
        testFileNames.add(filePath.replace(/\\/g, '/').replace(/^\.\//, ''));
      }
    }

    const fileEntries = Object.entries(mergedFiles);
    for (const [filePath, code] of fileEntries) {
      const pathCheck = validateSafeRelativePath(filePath);
      if (!pathCheck.ok) {
        securityViolations.push(pathCheck.reason);
      } else {
        scanCodeForDangerousCapabilities(code, pathCheck.normalized, securityViolations);
      }
    }

    if (securityViolations.length > 0) {
      for (const v of securityViolations) {
        logs.push(`[sandbox:security] VIOLATION: ${v}`);
      }
      const durationMs = Date.now() - started;
      this.storeLogs(runId, logs);
      return this.buildFailureResult(
        runId,
        durationMs,
        logs,
        `Security & clean-room policy violation (${securityViolations.length} issue(s))`,
        {
          passed: 0,
          failed: securityViolations.length,
          compilerErrors: 0,
          securityViolations,
          domainErrors: [],
          checks: [],
        }
      );
    }

    const hasCodeFiles = fileEntries.length > 0;
    const isAnalytics =
      input.taskKind === 'analytics' ||
      'eventSchema' in artifact ||
      'sqlKpis' in artifact ||
      'alertThresholds' in artifact;
    const isMarketing =
      input.taskKind === 'marketing' ||
      'landingCopyMarkdown' in artifact ||
      'quickstartCurl' in artifact;
    const isQaVectorsOnly =
      !hasCodeFiles && (input.taskKind === 'qa' || 'testVectors' in artifact);

    if (input.taskKind === 'analytics' || (!hasCodeFiles && isAnalytics)) {
      const res = validateAnalyticsArtifact(artifact);
      logs.push(...res.checks.map((c) => `[sandbox:analytics] ${c}`));
      logs.push(...res.errors.map((e) => `[sandbox:analytics] ERROR: ${e}`));
      const durationMs = Date.now() - started;
      this.storeLogs(runId, logs);
      if (res.errors.length > 0) {
        return this.buildFailureResult(
          runId,
          durationMs,
          logs,
          `Analytics artifact validation failed (${res.errors.length} error(s))`,
          {
            passed: res.checks.length,
            failed: res.errors.length,
            compilerErrors: 0,
            securityViolations: [],
            domainErrors: res.errors,
            checks: res.checks,
          }
        );
      }
      return {
        runId,
        passed: true,
        exitCode: 0,
        durationMs,
        logs,
        summary: `Analytics sandbox check passed (${res.checks.length} checks)`,
        securityViolation: false,
        testResults: {
          runId,
          passed: res.checks.length,
          failed: 0,
          exitCode: 0,
          durationMs,
          compilerErrors: 0,
          securityViolations: [],
          domainErrors: [],
          checks: res.checks,
          verifiedBySandbox: true,
        },
      };
    }

    if (input.taskKind === 'marketing' || (!hasCodeFiles && isMarketing)) {
      const res = validateMarketingArtifact(artifact);
      logs.push(...res.checks.map((c) => `[sandbox:marketing] ${c}`));
      logs.push(...res.errors.map((e) => `[sandbox:marketing] ERROR: ${e}`));
      const durationMs = Date.now() - started;
      this.storeLogs(runId, logs);
      if (res.errors.length > 0) {
        return this.buildFailureResult(
          runId,
          durationMs,
          logs,
          `Marketing artifact validation failed (${res.errors.length} error(s))`,
          {
            passed: res.checks.length,
            failed: res.errors.length,
            compilerErrors: 0,
            securityViolations: [],
            domainErrors: res.errors,
            checks: res.checks,
          }
        );
      }
      return {
        runId,
        passed: true,
        exitCode: 0,
        durationMs,
        logs,
        summary: `Marketing sandbox check passed (${res.checks.length} checks)`,
        securityViolation: false,
        testResults: {
          runId,
          passed: res.checks.length,
          failed: 0,
          exitCode: 0,
          durationMs,
          compilerErrors: 0,
          securityViolations: [],
          domainErrors: [],
          checks: res.checks,
          verifiedBySandbox: true,
        },
      };
    }

    if (hasCodeFiles) {
      const codeResult = await this.executeCodeFiles({
        runId,
        files: mergedFiles,
        testFileNames,
        language: 'typescript',
        timeoutMs: input.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        extraArtifactViolations: [],
      });

      const domainErrors: string[] = [];
      const checks = [...codeResult.testResults.checks];
      let passedCount = codeResult.testResults.passed;
      let failedCount = codeResult.testResults.failed;

      if (input.taskKind === 'qa' && testFileNames.size === 0 && 'testVectors' in artifact) {
        const vecRes = validateTestVectors(artifact.testVectors);
        passedCount += vecRes.passed;
        failedCount += vecRes.failed;
        domainErrors.push(...vecRes.errors);
        checks.push(...vecRes.checks);
        codeResult.logs.push(...vecRes.checks.map((c) => `[sandbox:qa] ${c}`));
        codeResult.logs.push(...vecRes.errors.map((e) => `[sandbox:qa] ERROR: ${e}`));
      } else if (input.taskKind === 'qa' && testFileNames.size === 0) {
        const msg = 'QA artifact requires runnable testFiles or non-empty structured testVectors';
        failedCount += 1;
        domainErrors.push(msg);
        codeResult.logs.push(`[sandbox:qa] ERROR: ${msg}`);
      }

      const combinedLogs = [...logs, ...codeResult.logs.slice(1)];
      this.storeLogs(runId, combinedLogs);
      const allPassed = codeResult.passed && domainErrors.length === 0 && failedCount === 0;
      const durationMs = Date.now() - started;

      return {
        runId,
        passed: allPassed,
        exitCode: allPassed ? 0 : codeResult.exitCode || 1,
        durationMs,
        logs: combinedLogs,
        summary: allPassed
          ? codeResult.summary
          : domainErrors[0] ?? codeResult.summary,
        securityViolation: codeResult.securityViolation,
        testResults: {
          ...codeResult.testResults,
          passed: passedCount,
          failed: failedCount,
          exitCode: allPassed ? 0 : codeResult.exitCode || 1,
          durationMs,
          domainErrors,
          checks,
        },
      };
    }

    if (isQaVectorsOnly) {
      const vecRes = validateTestVectors(artifact.testVectors);
      logs.push(...vecRes.checks.map((c) => `[sandbox:qa] ${c}`));
      logs.push(...vecRes.errors.map((e) => `[sandbox:qa] ERROR: ${e}`));
      const durationMs = Date.now() - started;
      this.storeLogs(runId, logs);
      if (vecRes.failed > 0 || vecRes.errors.length > 0) {
        return this.buildFailureResult(
          runId,
          durationMs,
          logs,
          vecRes.errors[0] ?? 'QA testVectors validation failed',
          {
            passed: vecRes.passed,
            failed: Math.max(1, vecRes.failed),
            compilerErrors: 0,
            securityViolations: [],
            domainErrors: vecRes.errors,
            checks: vecRes.checks,
          }
        );
      }
      return {
        runId,
        passed: true,
        exitCode: 0,
        durationMs,
        logs,
        summary: `QA testVectors verified (${vecRes.passed} passed)`,
        securityViolation: false,
        testResults: {
          runId,
          passed: vecRes.passed,
          failed: 0,
          exitCode: 0,
          durationMs,
          compilerErrors: 0,
          securityViolations: [],
          domainErrors: [],
          checks: vecRes.checks,
          verifiedBySandbox: true,
        },
      };
    }

    if (input.taskKind === 'oss' && typeof artifact.patchSummary === 'string' && Array.isArray(artifact.acceptanceChecks) && artifact.acceptanceChecks.length > 0) {
      logs.push('[sandbox:oss] Verified OSS patch summary and acceptance checks');
      const durationMs = Date.now() - started;
      this.storeLogs(runId, logs);
      return {
        runId,
        passed: true,
        exitCode: 0,
        durationMs,
        logs,
        summary: 'OSS summary artifact verified',
        securityViolation: false,
        testResults: {
          runId,
          passed: 1,
          failed: 0,
          exitCode: 0,
          durationMs,
          compilerErrors: 0,
          securityViolations: [],
          domainErrors: [],
          checks: ['Verified OSS patchSummary and acceptanceChecks'],
          verifiedBySandbox: true,
        },
      };
    }

    const msg =
      artifact.stub === true
        ? 'Rejected stub deliverable: { stub: true } contains no runnable code, tests, analytics schema, or marketing assets'
        : 'Deliverable artifact contains no verifiable code files, testFiles, analytics schema, marketing assets, or QA vectors';
    logs.push(`[sandbox] ERROR: ${msg}`);
    const durationMs = Date.now() - started;
    this.storeLogs(runId, logs);
    return this.buildFailureResult(runId, durationMs, logs, msg, {
      passed: 0,
      failed: 1,
      compilerErrors: 0,
      securityViolations: [],
      domainErrors: [msg],
      checks: [],
    });
  }

  private buildFailureResult(
    runId: string,
    durationMs: number,
    logs: string[],
    summary: string,
    info: {
      passed: number;
      failed: number;
      compilerErrors: number;
      securityViolations: string[];
      domainErrors: string[];
      checks: string[];
    }
  ): SandboxDetailedResult {
    return {
      runId,
      passed: false,
      exitCode: 1,
      durationMs,
      logs,
      summary,
      securityViolation: info.securityViolations.length > 0,
      testResults: {
        runId,
        passed: info.passed,
        failed: Math.max(1, info.failed),
        exitCode: 1,
        durationMs,
        compilerErrors: info.compilerErrors,
        securityViolations: info.securityViolations,
        domainErrors: info.domainErrors,
        checks: info.checks,
        verifiedBySandbox: true,
      },
    };
  }

  private async executeCodeFiles(opts: {
    runId: string;
    files: Record<string, string>;
    testFileNames: Set<string>;
    language: SandboxCheckInput['language'];
    timeoutMs: number;
    extraArtifactViolations: string[];
  }): Promise<SandboxDetailedResult> {
    const started = Date.now();
    const safeRunId = sanitizeRunId(opts.runId);
    const tmpDir = path.join('/tmp', `brokerforge-sandbox-${safeRunId}`);
    const logs: string[] = [`[sandbox:${opts.runId}] Created isolated workspace ${tmpDir}`];

    const normalizedFiles = new Map<string, string>();
    const securityViolations = [...opts.extraArtifactViolations];

    for (const [rawName, content] of Object.entries(opts.files)) {
      const pathCheck = validateSafeRelativePath(rawName);
      if (!pathCheck.ok) {
        securityViolations.push(pathCheck.reason);
        continue;
      }
      normalizedFiles.set(pathCheck.normalized, content);
      scanTextForLeaks(content, `file "${pathCheck.normalized}"`, securityViolations);
      if (
        opts.language === 'typescript' ||
        opts.language === 'javascript' ||
        isTypeScriptFilename(pathCheck.normalized) ||
        isJavaScriptFilename(pathCheck.normalized)
      ) {
        scanCodeForDangerousCapabilities(content, pathCheck.normalized, securityViolations);
      }
    }

    if (normalizedFiles.size === 0 && securityViolations.length === 0) {
      const msg = 'No code files supplied to sandbox';
      logs.push(`[sandbox] ERROR: ${msg}`);
      const durationMs = Date.now() - started;
      this.storeLogs(opts.runId, logs);
      return this.buildFailureResult(opts.runId, durationMs, logs, msg, {
        passed: 0,
        failed: 1,
        compilerErrors: 0,
        securityViolations: [],
        domainErrors: [msg],
        checks: [],
      });
    }

    if (securityViolations.length > 0) {
      for (const v of securityViolations) {
        logs.push(`[sandbox:security] VIOLATION: ${v}`);
      }
      const durationMs = Date.now() - started;
      this.storeLogs(opts.runId, logs);
      return this.buildFailureResult(
        opts.runId,
        durationMs,
        logs,
        `Security & clean-room policy violation (${securityViolations.length} issue(s))`,
        {
          passed: 0,
          failed: securityViolations.length,
          compilerErrors: 0,
          securityViolations,
          domainErrors: [],
          checks: [],
        }
      );
    }

    try {
      await fs.promises.mkdir(tmpDir, { recursive: true });

      const writtenAbsPaths: string[] = [];
      const tsRootNames: string[] = [];
      for (const [relPath, content] of normalizedFiles.entries()) {
        const dest = path.resolve(tmpDir, relPath);
        if (!dest.startsWith(tmpDir + path.sep)) {
          throw new Error(`Path escape blocked: ${relPath}`);
        }
        await fs.promises.mkdir(path.dirname(dest), { recursive: true });
        await fs.promises.writeFile(dest, content, 'utf8');
        writtenAbsPaths.push(dest);
        if (isTypeScriptFilename(relPath) || isJavaScriptFilename(relPath)) {
          tsRootNames.push(dest);
        }
      }

      if (opts.language === 'json' || opts.language === 'markdown') {
        if (opts.language === 'json') {
          for (const [relPath, content] of normalizedFiles.entries()) {
            try {
              JSON.parse(content);
            } catch (err) {
              const msg = `Invalid JSON in ${relPath}: ${(err as Error).message}`;
              logs.push(`[sandbox:json] ERROR: ${msg}`);
              const durationMs = Date.now() - started;
              this.storeLogs(opts.runId, logs);
              return this.buildFailureResult(opts.runId, durationMs, logs, msg, {
                passed: 0,
                failed: 1,
                compilerErrors: 1,
                securityViolations: [],
                domainErrors: [msg],
                checks: [],
              });
            }
          }
        }
        const durationMs = Date.now() - started;
        logs.push(`[sandbox:${opts.language}] Verified ${normalizedFiles.size} file(s)`);
        this.storeLogs(opts.runId, logs);
        return {
          runId: opts.runId,
          passed: true,
          exitCode: 0,
          durationMs,
          logs,
          summary: `Verified ${normalizedFiles.size} ${opts.language} file(s)`,
          securityViolation: false,
          testResults: {
            runId: opts.runId,
            passed: normalizedFiles.size,
            failed: 0,
            exitCode: 0,
            durationMs,
            compilerErrors: 0,
            securityViolations: [],
            domainErrors: [],
            checks: [`Verified ${normalizedFiles.size} ${opts.language} file(s)`],
            verifiedBySandbox: true,
          },
        };
      }

      // Write __vitest_shim.d.ts for TypeScript type checking
      const vitestDtsPath = path.join(tmpDir, '__vitest_shim.d.ts');
      await fs.promises.writeFile(vitestDtsPath, buildVitestShimDts(), 'utf8');

      const typesNodeRoot = resolveTypesNodeRoot();
      const compilerOptions: ts.CompilerOptions = {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        strict: true,
        allowJs: true,
        checkJs: false,
        noEmit: true,
        skipLibCheck: true,
        esModuleInterop: true,
        ...(typesNodeRoot ? { typeRoots: [typesNodeRoot], types: ['node'] } : {}),
      };

      const program = ts.createProgram([vitestDtsPath, ...tsRootNames], compilerOptions);
      const diagnostics = ts.getPreEmitDiagnostics(program);
      const compilerErrors: string[] = [];

      for (const diag of diagnostics) {
        const messageText = ts.flattenDiagnosticMessageText(diag.messageText, '\n');
        if (diag.file && typeof diag.start === 'number') {
          const pos = diag.file.getLineAndCharacterOfPosition(diag.start);
          const rel = path.relative(tmpDir, diag.file.fileName);
          compilerErrors.push(
            `${rel}:${pos.line + 1}:${pos.character + 1} TS${diag.code}: ${messageText}`
          );
        } else {
          compilerErrors.push(`TS${diag.code}: ${messageText}`);
        }
      }

      if (compilerErrors.length > 0) {
        for (const errLine of compilerErrors) {
          logs.push(`[sandbox:tsc] ERROR ${errLine}`);
        }
        const durationMs = Date.now() - started;
        this.storeLogs(opts.runId, logs);
        return this.buildFailureResult(
          opts.runId,
          durationMs,
          logs,
          `TypeScript compilation failed with ${compilerErrors.length} error(s)`,
          {
            passed: 0,
            failed: compilerErrors.length,
            compilerErrors: compilerErrors.length,
            securityViolations: [],
            domainErrors: [],
            checks: [],
          }
        );
      }

      logs.push(`[sandbox:tsc] Compiled ${tsRootNames.length} file(s) with 0 diagnostics`);

      // Transpile .ts/.js -> .mjs inside tmpDir/__dist
      const distDir = path.join(tmpDir, '__dist');
      await fs.promises.mkdir(distDir, { recursive: true });
      const vitestShimPath = path.join(distDir, '__vitest_shim.mjs');
      await fs.promises.writeFile(vitestShimPath, buildVitestShimMjs(), 'utf8');
      const vitestShimUrl = pathToFileURL(vitestShimPath).href;

      const transpiledFiles = new Map<string, string>();
      const transpiledMjsSet = new Set<string>();
      for (const [relPath, source] of normalizedFiles.entries()) {
        if (!isTypeScriptFilename(relPath) && !isJavaScriptFilename(relPath)) continue;
        const mjsRel = relPath.replace(/\.(ts|mts|tsx|js|mjs|cjs)$/, '.mjs');
        transpiledMjsSet.add(mjsRel);
        if (isTypeScriptFilename(relPath)) {
          const out = ts.transpileModule(source, {
            fileName: relPath,
            compilerOptions: {
              target: ts.ScriptTarget.ES2022,
              module: ts.ModuleKind.ESNext,
              esModuleInterop: true,
              isolatedModules: true,
            },
          });
          transpiledFiles.set(mjsRel, out.outputText);
        } else {
          transpiledFiles.set(mjsRel, source);
        }
      }

      const testEntryUrls: string[] = [];
      const moduleEntryUrls: string[] = [];
      for (const [mjsRel, rawCode] of transpiledFiles.entries()) {
        const rewritten = rewriteEsmImports(rawCode, mjsRel, transpiledMjsSet, vitestShimUrl);
        const outAbs = path.join(distDir, mjsRel);
        await fs.promises.mkdir(path.dirname(outAbs), { recursive: true });
        await fs.promises.writeFile(outAbs, rewritten, 'utf8');
        const originalRel = [...normalizedFiles.keys()].find(
          (k) => k.replace(/\.(ts|mts|tsx|js|mjs|cjs)$/, '.mjs') === mjsRel
        );
        const isTest =
          opts.testFileNames.has(mjsRel) ||
          (originalRel ? opts.testFileNames.has(originalRel) : false) ||
          isTestFilename(mjsRel);
        if (isTest) {
          testEntryUrls.push(pathToFileURL(outAbs).href);
        } else {
          moduleEntryUrls.push(pathToFileURL(outAbs).href);
        }
      }

      const hasTests = testEntryUrls.length > 0;
      const runnerCode = hasTests
        ? [
            `import { __runAllRegisteredTests } from ${JSON.stringify(vitestShimUrl)};`,
            ...testEntryUrls.map((u) => `await import(${JSON.stringify(u)});`),
            'const summary = await __runAllRegisteredTests();',
            'if (summary.total === 0) {',
            '  console.error("[vitest-shim] FAIL: Test files registered 0 test cases");',
            '  summary.failed += 1;',
            '}',
            `console.log(${JSON.stringify(SANDBOX_COUNTS_PREFIX)} + JSON.stringify({ passed: summary.passed, failed: summary.failed }));`,
            'if (summary.failed > 0) process.exitCode = 1;',
            '',
          ].join('\n')
        : [
            'let loaded = 0;',
            'let failed = 0;',
            ...moduleEntryUrls.map(
              (u) =>
                `try { await import(${JSON.stringify(u)}); loaded++; console.log("[sandbox:node] Loaded module OK"); } catch (err) { failed++; console.error("[sandbox:node] Module import error:", err?.message || err); }`
            ),
            `console.log(${JSON.stringify(SANDBOX_COUNTS_PREFIX)} + JSON.stringify({ passed: loaded, failed }));`,
            'if (failed > 0 || loaded === 0) process.exitCode = 1;',
            '',
          ].join('\n');

      const runnerPath = path.join(distDir, '__sandbox_runner.mjs');
      await fs.promises.writeFile(runnerPath, runnerCode, 'utf8');

      const execRes = await runIsolatedNodeScript(runnerPath, distDir, opts.timeoutMs);
      const stdoutLines = execRes.stdout
        .split(/\r?\n/)
        .map((l) => l.trimEnd())
        .filter(Boolean);
      const stderrLines = execRes.stderr
        .split(/\r?\n/)
        .map((l) => l.trimEnd())
        .filter(Boolean);

      let passedCount = 0;
      let failedCount = 0;
      for (const line of stdoutLines) {
        if (line.startsWith(SANDBOX_COUNTS_PREFIX)) {
          try {
            const parsed = JSON.parse(line.slice(SANDBOX_COUNTS_PREFIX.length)) as {
              passed?: number;
              failed?: number;
            };
            passedCount = Number(parsed.passed ?? 0);
            failedCount = Number(parsed.failed ?? 0);
          } catch {
            // ignore malformed count line
          }
        } else {
          logs.push(line);
        }
      }
      for (const line of stderrLines) {
        logs.push(`[stderr] ${line}`);
      }
      if (execRes.timedOut) {
        logs.push(`[sandbox:node] ERROR: Execution timed out after ${opts.timeoutMs}ms`);
        failedCount = Math.max(1, failedCount);
      }
      if (execRes.exitCode !== 0 && failedCount === 0) {
        failedCount = 1;
      }

      const totalDurationMs = Date.now() - started;
      const passed = !execRes.timedOut && execRes.exitCode === 0 && failedCount === 0;
      const summary = passed
        ? hasTests
          ? `TypeScript compiled cleanly and ${passedCount}/${passedCount} isolated test(s) passed in ${execRes.durationMs}ms`
          : `TypeScript compiled cleanly and ${passedCount} module(s) verified in isolated Node (${execRes.durationMs}ms)`
        : execRes.timedOut
          ? `Isolated sandbox timed out after ${opts.timeoutMs}ms`
          : `Isolated sandbox failed (exitCode=${execRes.exitCode}, passed=${passedCount}, failed=${failedCount})`;

      this.storeLogs(opts.runId, logs);

      return {
        runId: opts.runId,
        passed,
        exitCode: execRes.exitCode,
        durationMs: totalDurationMs,
        logs,
        summary,
        securityViolation: false,
        testResults: {
          runId: opts.runId,
          passed: passedCount,
          failed: failedCount,
          exitCode: execRes.exitCode,
          durationMs: totalDurationMs,
          compilerErrors: 0,
          securityViolations: [],
          domainErrors: [],
          checks: [
            `tsc diagnostics: 0 errors across ${tsRootNames.length} file(s)`,
            hasTests
              ? `isolated node vitest shim: ${passedCount} passed, ${failedCount} failed`
              : `isolated node module execution: ${passedCount} loaded`,
          ],
          verifiedBySandbox: true,
        },
      };
    } finally {
      await fs.promises.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}

export const nodeSandboxProvider = new NodeSandboxProvider();

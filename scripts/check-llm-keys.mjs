#!/usr/bin/env node
/**
 * Smoke-tests configured LLM provider keys in .env without ever printing raw secrets.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const envPath = path.join(rootDir, '.env');

function loadEnv(filePath) {
  if (!fs.existsSync(filePath)) return;
  const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    const val = trimmed.slice(eqIdx + 1).trim();
    if (!process.env[key]) {
      process.env[key] = val;
    }
  }
}

loadEnv(envPath);

function parseKeys(envName) {
  const raw = process.env[envName] || '';
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 25000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const started = Date.now();
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    const text = await res.text();
    return {
      status: res.status,
      ok: res.ok,
      latencyMs: Date.now() - started,
      bodyPreview: text.slice(0, 180).replace(/\s+/g, ' '),
    };
  } catch (err) {
    return {
      status: 0,
      ok: false,
      latencyMs: Date.now() - started,
      bodyPreview: String(err?.message || err),
    };
  } finally {
    clearTimeout(timer);
  }
}

async function checkGoogle(key) {
  // Try Gemini Developer API first, then Vertex AI Express API (for AQ.* keys)
  const devRes = await fetchWithTimeout(
    `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${encodeURIComponent(key)}`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: 'Reply with OK' }] }],
        generationConfig: { maxOutputTokens: 8 },
      }),
    }
  );
  if (devRes.status === 200) {
    return { ...devRes, endpoint: 'generativelanguage' };
  }
  const vertexRes = await fetchWithTimeout(
    `https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(key)}`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: 'Reply with OK' }] }],
        generationConfig: { maxOutputTokens: 8 },
      }),
    }
  );
  if (vertexRes.status === 200) {
    return { ...vertexRes, endpoint: 'aiplatform-vertex-express' };
  }
  return {
    status: vertexRes.status || devRes.status,
    ok: false,
    latencyMs: devRes.latencyMs + vertexRes.latencyMs,
    endpoint: `dev(${devRes.status})/vertex(${vertexRes.status})`,
    bodyPreview: vertexRes.bodyPreview || devRes.bodyPreview,
  };
}

async function checkGroq(key) {
  return fetchWithTimeout('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${key}`,
    },
    body: JSON.stringify({
      model: 'openai/gpt-oss-20b',
      messages: [{ role: 'user', content: 'Reply with OK' }],
      max_tokens: 16,
    }),
  });
}

async function checkOpenRouter(key) {
  // Check key validity and free/auto model completion
  const chatRes = await fetchWithTimeout('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${key}`,
    },
    body: JSON.stringify({
      model: 'openrouter/free',
      messages: [{ role: 'user', content: 'Reply with OK' }],
      max_tokens: 8,
    }),
  });
  if (chatRes.status === 200) return chatRes;
  const authRes = await fetchWithTimeout('https://openrouter.ai/api/v1/auth/key', {
    headers: { authorization: `Bearer ${key}` },
  });
  return authRes.status === 200 ? { ...authRes, endpoint: 'auth/key (chat:' + chatRes.status + ')' } : chatRes;
}

async function checkCloudflare(key) {
  let accountId = process.env.CLOUDFLARE_ACCOUNT_ID?.trim() || '';
  if (!accountId) {
    const accRes = await fetchWithTimeout('https://api.cloudflare.com/client/v4/accounts', {
      headers: { authorization: `Bearer ${key}` },
    });
    if (accRes.status === 200) {
      try {
        const parsed = JSON.parse(accRes.bodyPreview.length === 180 ? '{}' : accRes.bodyPreview);
        if (parsed?.result?.[0]?.id) accountId = parsed.result[0].id;
      } catch {
        // fallback below with full fetch
      }
    }
    if (!accountId && accRes.status === 200) {
      const fullRes = await fetch('https://api.cloudflare.com/client/v4/accounts', {
        headers: { authorization: `Bearer ${key}` },
      });
      const data = await fullRes.json();
      accountId = data?.result?.[0]?.id || '';
    }
    if (!accountId) {
      // Try user/tokens/verify as fallback
      const verifyRes = await fetchWithTimeout('https://api.cloudflare.com/client/v4/user/tokens/verify', {
        headers: { authorization: `Bearer ${key}` },
      });
      return {
        ...verifyRes,
        endpoint: `accounts(${accRes.status})/verify(${verifyRes.status})`,
      };
    }
  }
  const runRes = await fetchWithTimeout(
    `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/@cf/meta/llama-3.1-8b-instruct`,
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({
        messages: [{ role: 'user', content: 'Reply with OK' }],
        max_tokens: 8,
      }),
    }
  );
  return { ...runRes, discoveredAccountId: accountId };
}

async function checkMistral(key) {
  const res = await fetchWithTimeout('https://api.mistral.ai/v1/chat/completions', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${key}`,
    },
    body: JSON.stringify({
      model: 'mistral-small-latest',
      messages: [{ role: 'user', content: 'Reply with OK' }],
      max_tokens: 8,
    }),
  });
  return res;
}

async function checkCohere(key) {
  return fetchWithTimeout('https://api.cohere.com/v2/chat', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${key}`,
    },
    body: JSON.stringify({
      model: 'command-r-08-2024',
      messages: [{ role: 'user', content: 'Reply with OK' }],
      max_tokens: 8,
    }),
  });
}

async function checkNvidia(key) {
  return fetchWithTimeout('https://integrate.api.nvidia.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${key}`,
    },
    body: JSON.stringify({
      model: 'nvidia/nemotron-3.5-lightning-30b-a3b',
      messages: [{ role: 'user', content: 'Reply with OK' }],
      max_tokens: 16,
    }),
  });
}

const providers = [
  { name: 'google', env: 'GOOGLE_API_KEYS', fn: checkGoogle },
  { name: 'groq', env: 'GROQ_API_KEYS', fn: checkGroq },
  { name: 'openrouter', env: 'OPENROUTER_API_KEYS', fn: checkOpenRouter },
  { name: 'cloudflare', env: 'CLOUDFLARE_API_KEYS', fn: checkCloudflare },
  { name: 'mistral', env: 'MISTRAL_API_KEYS', fn: checkMistral },
  { name: 'cohere', env: 'COHERE_API_KEYS', fn: checkCohere },
  { name: 'nvidia', env: 'NVIDIA_API_KEYS', fn: checkNvidia },
];

async function main() {
  console.log('Checking LLM provider keys (raw keys redacted)...\n');
  const summary = [];

  for (const p of providers) {
    const keys = parseKeys(p.env);
    if (keys.length === 0) {
      console.log(`- ${p.name}: 0 keys configured`);
      summary.push({ provider: p.name, total: 0, passed: 0 });
      continue;
    }

    let passed = 0;
    for (let i = 0; i < keys.length; i++) {
      const result = await p.fn(keys[i]);
      const tag = result.status === 200 ? 'PASS' : 'FAIL';
      if (result.status === 200) passed++;
      const extra = result.endpoint ? ` [${result.endpoint}]` : '';
      const acct = result.discoveredAccountId ? ` (accountId=${result.discoveredAccountId})` : '';
      const detail = result.status === 200 ? '' : ` -> ${result.bodyPreview}`;
      console.log(`- ${p.name} key#${i + 1}: ${tag} HTTP ${result.status} (${result.latencyMs}ms)${extra}${acct}${detail}`);
    }
    summary.push({ provider: p.name, total: keys.length, passed });
  }

  console.log('\nSummary:');
  for (const s of summary) {
    console.log(`  ${s.provider}: ${s.passed}/${s.total} HTTP 200`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

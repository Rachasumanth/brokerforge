import crypto from 'node:crypto';

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'your', 'our',
  'are', 'was', 'were', 'will', 'can', 'using', 'used', 'via', 'per', 'all',
  'not', 'but', 'have', 'has', 'had', 'any', 'api', 'app', 'saas', 'platform',
  'system', 'tool', 'software', 'solution', 'service', 'team', 'teams', 'data',
]);

/**
 * Tokenizes text into normalized terms excluding common stop words.
 */
export function tokenizeNormalized(text: string, dropStopWords = false): string[] {
  const raw = text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2);
  if (!dropStopWords) return raw;
  return raw.filter((t) => t.length >= 3 && !STOP_WORDS.has(t));
}

function computeHashedEmbedding(text: string, dims: number): number[] {
  const vec = new Array<number>(dims).fill(0);
  const tokens = tokenizeNormalized(text, false);

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    const h = crypto.createHash('sha256').update(token).digest();
    const idx1 = h[0] % dims;
    const idx2 = h[1] % dims;
    const sign1 = (h[2] & 1) === 0 ? 1 : -1;
    const sign2 = (h[3] & 1) === 0 ? 1 : -1;
    vec[idx1] += sign1 * 1.0;
    vec[idx2] += sign2 * 0.5;

    if (i + 1 < tokens.length) {
      const bigram = `${token}_${tokens[i + 1]}`;
      const hb = crypto.createHash('sha256').update(bigram).digest();
      vec[hb[0] % dims] += ((hb[1] & 1) === 0 ? 1 : -1) * 0.75;
    }
  }

  const norm = Math.sqrt(vec.reduce((acc, v) => acc + v * v, 0)) || 1;
  return vec.map((v) => Number((v / norm).toFixed(6)));
}

/**
 * L2-normalizes a vector to unit Euclidean length.
 */
export function l2Normalize(vec: number[]): number[] {
  let sumSq = 0;
  for (let i = 0; i < vec.length; i++) {
    sumSq += vec[i] * vec[i];
  }
  const norm = Math.sqrt(sumSq);
  if (!Number.isFinite(norm) || norm === 0) {
    return vec.map(() => 0);
  }
  return vec.map((v) => v / norm);
}

/**
 * Computes a deterministic 64-dimensional unit embedding aligned with `@brokerforge/db`.
 */
export function computeTextEmbedding64(text: string): number[] {
  return computeHashedEmbedding(text, 64);
}

/**
 * Computes a deterministic 128-dimensional unit embedding aligned with `@brokerforge/db`.
 */
export function computeTextEmbedding128(text: string): number[] {
  return computeHashedEmbedding(text, 128);
}

/**
 * Computes cosine similarity clamped to [0, 1] for non-negative semantic comparison.
 */
export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  if (!denom) return 0;
  return Math.max(0, Math.min(1, dot / denom));
}

/**
 * Computes unigram + bigram Jaccard similarity over meaningful domain terms.
 */
export function lexicalJaccardSimilarity(textA: string, textB: string): number {
  const tokensA = tokenizeNormalized(textA, true);
  const tokensB = tokenizeNormalized(textB, true);
  if (tokensA.length === 0 || tokensB.length === 0) return 0;

  const setA = new Set<string>(tokensA);
  const setB = new Set<string>(tokensB);
  for (let i = 0; i + 1 < tokensA.length; i++) {
    setA.add(`${tokensA[i]}_${tokensA[i + 1]}`);
  }
  for (let i = 0; i + 1 < tokensB.length; i++) {
    setB.add(`${tokensB[i]}_${tokensB[i + 1]}`);
  }

  let intersection = 0;
  for (const item of setA) {
    if (setB.has(item)) intersection++;
  }
  const union = setA.size + setB.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

/**
 * Combines vector cosine similarity with lexical Jaccard overlap into a [0, 1] score.
 */
export function computeCombinedTextSimilarity(
  textA: string,
  embeddingA: number[],
  textB: string,
  embeddingB?: number[] | null
): number {
  const fallbackVecB =
    embeddingA.length === 128 ? computeTextEmbedding128(textB) : computeTextEmbedding64(textB);
  const vecB =
    embeddingB && embeddingB.length === embeddingA.length ? embeddingB : fallbackVecB;
  const cos = cosineSimilarity(embeddingA, vecB);
  const jaccard = lexicalJaccardSimilarity(textA, textB);
  // Preserve strong neural cosine match while still catching exact/near lexical duplicates across hash/neural spaces.
  const combined = Math.max(cos, jaccard, 0.55 * cos + 0.45 * Math.min(1, jaccard * 1.35));
  return Number(Math.max(0, Math.min(1, combined)).toFixed(4));
}

/**
 * Computes a deterministic 0x-prefixed SHA-256 hex digest.
 */
export function computeSha256Hex(input: string | Buffer): string {
  return '0x' + crypto.createHash('sha256').update(input).digest('hex');
}

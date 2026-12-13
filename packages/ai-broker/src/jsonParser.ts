import { z } from 'zod';

/**
 * Extracts and parses a JSON object or array from raw LLM text output.
 * Strips reasoning tags (`<think>...</think>`) and markdown code fences.
 */
export function extractJsonFromText(rawText: string): unknown {
  let cleaned = rawText
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .trim();

  // Extract fenced JSON block if present
  const fenceMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch && fenceMatch[1]) {
    cleaned = fenceMatch[1].trim();
  }

  try {
    return JSON.parse(cleaned);
  } catch {
    // Fall through to balanced delimiter scan
  }

  const startObj = cleaned.indexOf('{');
  const startArr = cleaned.indexOf('[');
  let start = -1;
  let openChar = '{';
  let closeChar = '}';

  if (startObj !== -1 && (startArr === -1 || startObj < startArr)) {
    start = startObj;
    openChar = '{';
    closeChar = '}';
  } else if (startArr !== -1) {
    start = startArr;
    openChar = '[';
    closeChar = ']';
  }

  if (start === -1) {
    throw new Error(`No JSON object or array found in LLM response: ${cleaned.slice(0, 160)}`);
  }

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = start; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === openChar) {
      depth++;
    } else if (ch === closeChar) {
      depth--;
      if (depth === 0) {
        const candidate = cleaned.slice(start, i + 1);
        return JSON.parse(candidate);
      }
    }
  }

  throw new Error(`Unterminated JSON payload in LLM response: ${cleaned.slice(0, 160)}`);
}

/**
 * Generates a concise human/LLM-readable JSON shape description from a Zod schema.
 */
export function describeZodSchema(schema: z.ZodTypeAny, depth = 0): string {
  if (depth > 4) return 'unknown';
  const def = schema._def as Record<string, unknown>;
  const typeName = String(def.typeName ?? '');

  switch (typeName) {
    case 'ZodString':
      return 'string';
    case 'ZodNumber':
      return 'number';
    case 'ZodBoolean':
      return 'boolean';
    case 'ZodLiteral':
      return JSON.stringify(def.value);
    case 'ZodEnum':
      return (def.values as string[]).map((v) => JSON.stringify(v)).join(' | ');
    case 'ZodArray':
      return `${describeZodSchema(def.type as z.ZodTypeAny, depth + 1)}[]`;
    case 'ZodOptional':
      return `${describeZodSchema(def.innerType as z.ZodTypeAny, depth)} (optional)`;
    case 'ZodNullable':
      return `${describeZodSchema(def.innerType as z.ZodTypeAny, depth)} | null`;
    case 'ZodDefault':
      return describeZodSchema(def.innerType as z.ZodTypeAny, depth);
    case 'ZodRecord':
      return `Record<string, ${describeZodSchema(def.valueType as z.ZodTypeAny, depth + 1)}>`;
    case 'ZodUnion':
      return (def.options as z.ZodTypeAny[])
        .map((opt) => describeZodSchema(opt, depth + 1))
        .join(' | ');
    case 'ZodObject': {
      const shapeFn = def.shape as () => Record<string, z.ZodTypeAny>;
      const shape = typeof shapeFn === 'function' ? shapeFn() : {};
      const entries = Object.entries(shape).map(
        ([key, val]) => `${JSON.stringify(key)}: ${describeZodSchema(val, depth + 1)}`
      );
      return `{ ${entries.join(', ')} }`;
    }
    default:
      return 'unknown';
  }
}

/**
 * Parses and validates LLM text output against a Zod schema.
 */
export function parseAndValidateStructuredOutput<T>(rawText: string, schema: z.ZodType<T>): T {
  const parsed = extractJsonFromText(rawText);
  return schema.parse(parsed);
}

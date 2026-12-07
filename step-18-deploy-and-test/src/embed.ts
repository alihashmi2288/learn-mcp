export const EMBEDDING_DIMS = 1024;
export const SIMILARITY_THRESHOLD = 0.30;

const SYNONYM_GROUPS: Record<string, string[]> = {
  discount: ["discount", "markdown", "rebate", "off", "price", "reduction", "percent", "promo"],
  return: ["return", "returns", "refund", "refunds", "exchange", "opened", "damaged", "unopened", "restock"],
  credit: ["credit", "net", "invoice", "payment", "terms", "overdue", "limit", "days", "billing"],
  cold: ["cold", "chill", "refrigerated", "vaccine", "vaccines", "insulated", "thermal", "cooler", "ice", "storage"],
  grain: ["rice", "basmati", "flour", "wheat", "grain", "grains", "sack", "baking", "pantry"],
  oil: ["oil", "cooking", "frying", "canola", "sunflower", "kitchen"],
  tea: ["tea", "green", "beverage", "drink", "leaf", "brew"],
  sugar: ["sugar", "sweetener", "cane", "granulated", "bakery"],
};

const TOKEN_TO_CANONICAL = new Map<string, string>();
for (const [canonical, words] of Object.entries(SYNONYM_GROUPS)) {
  for (const w of words) {
    TOKEN_TO_CANONICAL.set(w, canonical);
  }
}

function fnv1a(str: string, seed = 2166136261): number {
  let h = seed >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h;
}

/**
 * Deterministic 1,024-dim unit-normalized embedder for unit tests and CI
 * (no network or Cloudflare API token required).
 */
export function deterministicEmbed(texts: string[]): number[][] {
  return texts.map((text) => {
    const vec = new Float64Array(EMBEDDING_DIMS);
    const cleaned = text.toLowerCase().replace(/[^a-z0-9\s]/g, " ");
    const tokens = cleaned.split(/\s+/).filter((t) => t.length >= 2);

    for (const tok of tokens) {
      const canonical = TOKEN_TO_CANONICAL.get(tok) ?? tok;
      const idx1 = fnv1a(`w:${canonical}`) % EMBEDDING_DIMS;
      const idx2 = fnv1a(`w2:${canonical}`, 0x9e3779b9) % EMBEDDING_DIMS;
      vec[idx1] += 2.0;
      vec[idx2] += 1.5;

      // Character trigrams for partial stem overlap
      for (let i = 0; i <= tok.length - 3; i++) {
        const tri = tok.slice(i, i + 3);
        const triIdx = fnv1a(`t:${tri}`) % EMBEDDING_DIMS;
        vec[triIdx] += 0.4;
      }
    }

    let normSq = 0;
    for (let i = 0; i < EMBEDDING_DIMS; i++) {
      normSq += vec[i] * vec[i];
    }
    const norm = Math.sqrt(normSq) || 1;
    const out = new Array<number>(EMBEDDING_DIMS);
    for (let i = 0; i < EMBEDDING_DIMS; i++) {
      out[i] = Number((vec[i] / norm).toFixed(6));
    }
    return out;
  });
}

export interface EmbedEnv {
  AI?: {
    run: (model: string, input: { text: string[] }) => Promise<{ data?: number[][] }>;
  };
  USE_TEST_EMBEDDER?: string;
}

export async function embedTexts(env: EmbedEnv, texts: string[]): Promise<number[][]> {
  if (texts.length === 0) return [];

  let vectors: number[][];
  if (env.USE_TEST_EMBEDDER === "true" || !env.AI) {
    vectors = deterministicEmbed(texts);
  } else {
    const res = await env.AI.run("@cf/baai/bge-m3", { text: texts });
    if (!res?.data || !Array.isArray(res.data)) {
      throw new Error("Workers AI @cf/baai/bge-m3 returned no embedding data");
    }
    vectors = res.data;
  }

  if (vectors.length !== texts.length) {
    throw new Error(`Expected ${texts.length} embeddings, got ${vectors.length}`);
  }
  for (let i = 0; i < vectors.length; i++) {
    if (!Array.isArray(vectors[i]) || vectors[i].length !== EMBEDDING_DIMS) {
      throw new Error(
        `Embedding[${i}] has ${vectors[i]?.length ?? 0} dimensions; expected ${EMBEDDING_DIMS}`
      );
    }
  }
  return vectors;
}

export function toPgVector(vec: number[]): string {
  if (vec.length !== EMBEDDING_DIMS) {
    throw new Error(`Vector dimension mismatch: expected ${EMBEDDING_DIMS}, got ${vec.length}`);
  }
  return `[${vec.join(",")}]`;
}

export function splitPolicyRules(text: string): Array<{ line: number; content: string }> {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
    .map((content, idx) => ({ line: idx + 1, content }));
}

import type { ClientMetadataResourceFetch } from "@better-auth/oauth-provider";

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const UPSTREAM_TRANSIENT_OR_WAF_STATUSES = new Set([403, 408, 425, 429, 500, 502, 503, 504, 520, 521, 522, 523, 524]);
const MAX_CACHE_ENTRIES = 64;
const MAX_CACHEABLE_BYTES = 16_384;
const DEFAULT_TTL_MS = 900_000; // 15 minutes cross-isolate freshness
const MIN_TTL_MS = 300_000; // 5 minutes minimum
const MAX_TTL_MS = 1_800_000; // 30 minutes maximum
const STALE_TTL_MS = 86_400_000; // 24 hours stale-if-error window

interface CachedCimdDocument {
  bodyText: string;
  headers: Array<[string, string]>;
  expiresAt: number;
}

const cimdDocumentCache = new Map<string, CachedCimdDocument>();
const ensuredD1CacheTables = new WeakSet<D1Database>();

export function clearCimdMemoryCache(): void {
  cimdDocumentCache.clear();
}

function computeCacheTtlMs(cacheControl: string | null): number | null {
  if (!cacheControl) return DEFAULT_TTL_MS;
  const lower = cacheControl.toLowerCase();
  if (lower.includes("no-store") || lower.includes("private")) {
    return null;
  }
  const maxAgeMatch = /\bmax-age=(\d+)\b/.exec(lower);
  if (!maxAgeMatch) return DEFAULT_TTL_MS;
  const seconds = Number(maxAgeMatch[1]);
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  return Math.min(MAX_TTL_MS, Math.max(MIN_TTL_MS, seconds * 1000));
}

function readCachedDocument(key: string): CachedCimdDocument | undefined {
  const entry = cimdDocumentCache.get(key);
  if (!entry) return undefined;
  if (entry.expiresAt <= Date.now()) {
    cimdDocumentCache.delete(key);
    return undefined;
  }
  cimdDocumentCache.delete(key);
  cimdDocumentCache.set(key, entry);
  return entry;
}

function writeCachedDocument(key: string, entry: CachedCimdDocument): void {
  cimdDocumentCache.delete(key);
  while (cimdDocumentCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = cimdDocumentCache.keys().next().value;
    if (typeof oldest !== "string") break;
    cimdDocumentCache.delete(oldest);
  }
  cimdDocumentCache.set(key, entry);
}

async function ensureD1CacheTable(d1: D1Database): Promise<void> {
  if (ensuredD1CacheTables.has(d1)) return;
  await d1
    .prepare(
      `CREATE TABLE IF NOT EXISTS cimd_http_cache (
         url TEXT PRIMARY KEY,
         body TEXT NOT NULL,
         headers TEXT NOT NULL,
         fresh_until INTEGER NOT NULL,
         stale_until INTEGER NOT NULL
       )`
    )
    .run();
  ensuredD1CacheTables.add(d1);
}

async function readD1CachedDocument(
  d1: D1Database,
  url: string,
  allowStale: boolean
): Promise<CachedCimdDocument | undefined> {
  try {
    await ensureD1CacheTable(d1);
    const row = await d1
      .prepare(
        `SELECT body, headers, fresh_until, stale_until FROM cimd_http_cache WHERE url = ? LIMIT 1`
      )
      .bind(url)
      .first<{
        body: string;
        headers: string;
        fresh_until: number;
        stale_until: number;
      }>();
    if (!row) return undefined;
    const now = Date.now();
    const limit = allowStale ? row.stale_until : row.fresh_until;
    if (limit <= now) return undefined;
    const headers = JSON.parse(row.headers) as Array<[string, string]>;
    return {
      bodyText: row.body,
      headers,
      expiresAt: row.fresh_until,
    };
  } catch {
    return undefined;
  }
}

async function writeD1CachedDocument(
  d1: D1Database,
  url: string,
  bodyText: string,
  headers: Array<[string, string]>,
  ttlMs: number
): Promise<void> {
  try {
    await ensureD1CacheTable(d1);
    const now = Date.now();
    await d1
      .prepare(
        `INSERT INTO cimd_http_cache (url, body, headers, fresh_until, stale_until)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(url) DO UPDATE SET
           body = excluded.body,
           headers = excluded.headers,
           fresh_until = excluded.fresh_until,
           stale_until = excluded.stale_until`
      )
      .bind(url, bodyText, JSON.stringify(headers), now + ttlMs, now + STALE_TTL_MS)
      .run();
  } catch {
    // Best-effort cache write
  }
}

function isPrivateOrLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    host === "localhost" ||
    host === "::1" ||
    host === "0.0.0.0" ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    return true;
  }

  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!ipv4Match) return false;

  const [, aStr, bStr] = ipv4Match;
  const a = Number(aStr);
  const b = Number(bStr);

  return (
    a === 127 ||
    a === 10 ||
    a === 0 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127)
  );
}

/**
 * Safe Client ID Metadata Document (CIMD) fetcher:
 * - Enforces HTTPS and rejects RFC 6890 / loopback / private hosts.
 * - Uses `redirect: "manual"` and rejects 301/302/303/307/308 redirects.
 * - Allows 304 Not Modified so Better Auth CIMD conditional revalidation works.
 * - Caches validated 200 JSON documents in isolate memory AND globally in D1 (`AUTH_DB`) so
 *   cross-region token exchange isolates (e.g. US Workers serving Claude's backend after an
 *   APAC browser `/authorize`) do not trigger upstream Cloudflare Bot Management 403 challenges.
 * - Falls back to D1 stale cache or maps upstream WAF 403/429/network timeouts to HTTP 503
 *   so `@better-auth/cimd` `metadataStaleIfError` can serve the stored `oauthClient` row.
 */
export function createSafeCimdFetch(
  baseFetch: typeof fetch = fetch,
  d1?: D1Database
): ClientMetadataResourceFetch {
  const useCache = baseFetch === fetch;

  return async (input, init) => {
    const url =
      input instanceof Request
        ? new URL(input.url)
        : input instanceof URL
          ? input
          : new URL(input);

    if (url.protocol !== "https:") {
      throw new Error(`CIMD metadata URL must use HTTPS (got ${url.protocol})`);
    }
    if (isPrivateOrLoopbackHost(url.hostname)) {
      throw new Error(`CIMD metadata host "${url.hostname}" is not permitted`);
    }

    const reqHeaders = new Headers(init?.headers);
    const hasConditional =
      reqHeaders.has("if-none-match") || reqHeaders.has("if-modified-since");

    if (useCache && !hasConditional) {
      const memCached = readCachedDocument(url.href);
      if (memCached) {
        return new Response(memCached.bodyText, {
          status: 200,
          headers: memCached.headers,
        });
      }
      if (d1) {
        const d1Cached = await readD1CachedDocument(d1, url.href, false);
        if (d1Cached) {
          writeCachedDocument(url.href, d1Cached);
          return new Response(d1Cached.bodyText, {
            status: 200,
            headers: d1Cached.headers,
          });
        }
      }
    }

    if (useCache && !reqHeaders.has("user-agent")) {
      reqHeaders.set(
        "User-Agent",
        "Mozilla/5.0 (compatible; Stockroom-MCP-OAuth/1.0; +https://modelcontextprotocol.io)"
      );
    }

    let response: Response;
    try {
      response = await baseFetch(input, {
        ...init,
        headers: useCache ? reqHeaders : init?.headers,
        redirect: "manual",
      });
    } catch (err) {
      if (useCache && d1) {
        const stale = await readD1CachedDocument(d1, url.href, true);
        if (stale) {
          return new Response(stale.bodyText, {
            status: 200,
            headers: stale.headers,
          });
        }
        return new Response("Upstream CIMD fetch network timeout", { status: 503 });
      }
      throw err;
    }

    if (REDIRECT_STATUSES.has(response.status)) {
      throw new Error(
        `CIMD metadata fetch refused HTTP ${response.status} redirect from ${url.origin}`
      );
    }

    // 304 Not Modified is valid for If-None-Match cache revalidation
    if (response.status === 304) {
      return response;
    }

    if (useCache && response.status === 200) {
      const contentType = response.headers.get("content-type") ?? "";
      const ttlMs = computeCacheTtlMs(response.headers.get("cache-control"));
      if (ttlMs !== null && /json/i.test(contentType)) {
        const bodyText = await response.text();
        const byteLen = new TextEncoder().encode(bodyText).byteLength;
        const headerPairs: Array<[string, string]> = [];
        response.headers.forEach((v, k) => {
          headerPairs.push([k, v]);
        });
        if (byteLen <= MAX_CACHEABLE_BYTES) {
          const entry: CachedCimdDocument = {
            bodyText,
            headers: headerPairs,
            expiresAt: Date.now() + ttlMs,
          };
          writeCachedDocument(url.href, entry);
          if (d1) {
            await writeD1CachedDocument(d1, url.href, bodyText, headerPairs, ttlMs);
          }
        }
        return new Response(bodyText, {
          status: 200,
          headers: headerPairs,
        });
      }
    }

    // Upstream WAF challenge (403/429) or 5xx on a previously validated client:
    // serve D1 stale cache if available, otherwise return 503 so Better Auth CIMD
    // activates `metadataStaleIfError` using the stored `oauthClient` D1 record.
    if (useCache && d1 && UPSTREAM_TRANSIENT_OR_WAF_STATUSES.has(response.status)) {
      const stale = await readD1CachedDocument(d1, url.href, true);
      if (stale) {
        return new Response(stale.bodyText, {
          status: 200,
          headers: stale.headers,
        });
      }
      return new Response(`Upstream CIMD temporarily unavailable (${response.status})`, {
        status: 503,
      });
    }

    return response;
  };
}

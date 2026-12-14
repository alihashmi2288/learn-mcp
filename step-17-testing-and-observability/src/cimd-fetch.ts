import type { ClientMetadataResourceFetch } from "@better-auth/oauth-provider";

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MAX_CACHE_ENTRIES = 64;
const MAX_CACHEABLE_BYTES = 16_384;
const DEFAULT_TTL_MS = 300_000; // 5 minutes
const MIN_TTL_MS = 60_000; // 1 minute
const MAX_TTL_MS = 900_000; // 15 minutes

interface CachedCimdDocument {
  bodyText: string;
  headers: Array<[string, string]>;
  expiresAt: number;
}

/**
 * Plain-data isolate cache (strings + numbers only; never stores I/O streams or Promises).
 * Eliminates repeated 1.7s+ outbound CIMD fetches across /authorize, /sign-in, /consent, and /token.
 */
const cimdDocumentCache = new Map<string, CachedCimdDocument>();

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
 * - Caches validated 200 JSON documents as plain strings in isolate memory when using global fetch.
 */
export function createSafeCimdFetch(
  baseFetch: typeof fetch = fetch
): ClientMetadataResourceFetch {
  const useMemoryCache = baseFetch === fetch;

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

    if (useMemoryCache && !hasConditional) {
      const cached = readCachedDocument(url.href);
      if (cached) {
        return new Response(cached.bodyText, {
          status: 200,
          headers: cached.headers,
        });
      }
    }

    if (useMemoryCache && !reqHeaders.has("user-agent")) {
      reqHeaders.set("User-Agent", "Stockroom-MCP-Server/1.0");
    }

    const response = await baseFetch(input, {
      ...init,
      headers: useMemoryCache ? reqHeaders : init?.headers,
      redirect: "manual",
    });

    if (REDIRECT_STATUSES.has(response.status)) {
      throw new Error(
        `CIMD metadata fetch refused HTTP ${response.status} redirect from ${url.origin}`
      );
    }

    // 304 Not Modified is valid for If-None-Match cache revalidation
    if (response.status === 304) {
      return response;
    }

    if (useMemoryCache && response.status === 200) {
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
          writeCachedDocument(url.href, {
            bodyText,
            headers: headerPairs,
            expiresAt: Date.now() + ttlMs,
          });
        }
        return new Response(bodyText, {
          status: 200,
          headers: headerPairs,
        });
      }
    }

    return response;
  };
}

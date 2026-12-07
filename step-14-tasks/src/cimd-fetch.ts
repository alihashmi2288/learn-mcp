import type { ClientMetadataResourceFetch } from "@better-auth/oauth-provider";

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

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
 */
export function createSafeCimdFetch(
  baseFetch: typeof fetch = fetch
): ClientMetadataResourceFetch {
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

    const response = await baseFetch(input, {
      ...init,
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

    return response;
  };
}

import "server-only";

import { PromiseCache } from "@/lib/server/cache";
import { applyCustomHeaders } from "@/lib/server/custom-headers";
import { createLogger } from "@/lib/server/logger";
import type { GetSecuritySettingsResponseJson } from "@zitadel/proto/zitadel/settings/v2/settings_service_pb";

const logger = createLogger("security-settings");

let cacheConfig: Record<string, number> = {};
try {
  if (process.env.API_CACHE_CONFIG) {
    cacheConfig = JSON.parse(process.env.API_CACHE_CONFIG);
  }
} catch (e) {
  logger.error("Failed to parse API_CACHE_CONFIG", { error: e });
}

/** Cache TTL: defaults to longMinutes (1 hour). Security settings rarely change. */
const CACHE_TTL_MS = (cacheConfig.longMinutes ?? 60) * 60 * 1000;

/**
 * Bounded LRU cache for security settings per instance host.
 *
 * Uses the shared PromiseCache which provides:
 * - LRU eviction (capped by API_CACHE_CONFIG maxSize, default 10 000)
 * - Automatic TTL expiry (API_CACHE_CONFIG longMinutes, default 60 min)
 * - Stale-while-revalidate (serves stale data while refreshing in background)
 * - Built-in in-flight request deduplication
 */
const cache = new PromiseCache(Number(cacheConfig.maxSize) || 10_000);

/**
 * Resolves an authentication token from available credential sources.
 * Priority: system user JWT > login client key > service account token.
 */
async function resolveAuthToken(): Promise<string> {
  const { hasSystemUserCredentials, hasLoginClientKey, hasServiceUserToken } = await import("@/lib/server/deployment");

  if (hasSystemUserCredentials()) {
    const { systemAPIToken } = await import("@/lib/server/api");
    return systemAPIToken();
  }
  if (hasLoginClientKey()) {
    const { loginClientKeyToken } = await import("@/lib/server/api");
    return loginClientKeyToken();
  }
  if (hasServiceUserToken()) {
    return process.env.ZITADEL_SERVICE_USER_TOKEN!;
  }
  throw new Error("No authentication credentials found");
}

/**
 * Fetches iframe origins from security settings using the ZITADEL API directly
 * via the Connect protocol (POST + JSON). This uses raw fetch (no connectRPC
 * node transport) so it stays compatible with the Next.js proxy runtime.
 *
 * Uses the same header pattern as createServerTransport in zitadel.ts:
 * - baseUrl (ZITADEL_API_URL) as the fetch URL
 * - x-zitadel-instance-host and x-zitadel-public-host as headers
 * - CUSTOM_REQUEST_HEADERS applied
 *
 * Results are cached in-memory for 1 hour per instance host using a bounded
 * LRU cache. Concurrent requests for the same key share a single in-flight
 * promise to prevent thundering-herd stampedes on the backend.
 *
 * @param baseUrl - The ZITADEL API base URL (ZITADEL_API_URL)
 * @param instanceHost - Optional instance host for multi-tenant routing
 * @param publicHost - Optional public host for multi-tenant routing
 * @returns An array of allowed iframe origins, or null if not configured
 */
export async function getIframeOrigins(
  baseUrl: string,
  instanceHost?: string,
  publicHost?: string,
): Promise<string[] | null> {
  const cacheKey = instanceHost || "__default__";

  // The fetcher returns null (not undefined) because lru-cache treats
  // undefined as a fetch failure.
  return cache.getOrFetch<string[] | null>(
    cacheKey,
    () => fetchIframeOrigins(baseUrl, instanceHost, publicHost),
    CACHE_TTL_MS,
  );
}

async function fetchIframeOrigins(baseUrl: string, instanceHost?: string, publicHost?: string): Promise<string[] | null> {
  const token = await resolveAuthToken();
  // Use Headers so header names are matched case-insensitively, like the
  // Headers object used by createServerTransport. A plain object would keep
  // e.g. "x-zitadel-public-host" and "X-Zitadel-Public-Host" as two keys and
  // fetch would join them into a single comma-separated value.
  const reqHeaders = new Headers({
    "Content-Type": "application/json",
    Authorization: `Bearer ${token}`,
  });

  // Apply instance/public host headers — same pattern as createServerTransport
  if (instanceHost) {
    reqHeaders.set("x-zitadel-instance-host", instanceHost);
  }
  if (publicHost) {
    reqHeaders.set("x-zitadel-public-host", publicHost);
  }

  // Apply custom headers from environment
  applyCustomHeaders({
    set: (key, value) => {
      reqHeaders.set(key, value);
    },
    remove: (key) => {
      reqHeaders.delete(key);
    },
  });

  const response = await fetch(`${baseUrl}/zitadel.settings.v2.SettingsService/GetSecuritySettings`, {
    method: "POST",
    headers: reqHeaders,
    body: "{}",
    cache: "no-store",
  });

  if (!response.ok) {
    logger.error("Failed to fetch security settings from API", {
      status: response.status,
      statusText: response.statusText,
    });
    // Return null instead of undefined — lru-cache treats undefined as a
    // fetch failure and throws "fetch() returned undefined".
    return null;
  }

  const data: GetSecuritySettingsResponseJson = await response.json();
  const settings = data.settings;

  const origins = settings?.embeddedIframe?.enabled ? settings.embeddedIframe.allowedOrigins : null;

  return origins && origins.length > 0 ? origins : null;
}

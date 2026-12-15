import "server-only";

import { getPublicHost } from "@/lib/server/host";
import { createLogger } from "@/lib/server/logger";
import { createSignedProof, isSignedProofValid } from "@/lib/server/signed-proof";
import { getApplicationByClientId, getAuthRequest, ServiceConfig } from "@/lib/server/zitadel";
import { Application } from "@zitadel/proto/zitadel/application/v2/application_pb";
import { OIDCApplicationType } from "@zitadel/proto/zitadel/application/v2/oidc_pb";
import { NextRequest } from "next/server";

const logger = createLogger("app-success-page");

/**
 * Same rule as the Go login (v1, `hasSucceededPage`): an OIDC application of type
 * Native gets the success page unless "Skip Native App Success Page" is set.
 */
export function hasAppSuccessPage(app: Application | null | undefined): boolean {
  if (!app || app.configuration.case !== "oidcConfiguration") {
    return false;
  }
  const oidc = app.configuration.value;
  return oidc.applicationType === OIDCApplicationType.OIDC_APP_TYPE_NATIVE && !oidc.skipNativeAppSuccessPage;
}

/**
 * Whether the application with this client ID must see the success page before the
 * login redirects to it. Fails open to the direct redirect (false) if the lookup fails.
 */
export async function needsAppSuccessPageForClient({
  serviceConfig,
  clientId,
}: {
  serviceConfig: ServiceConfig;
  clientId: string;
}): Promise<boolean> {
  if (!clientId) {
    return false;
  }
  try {
    const app = await getApplicationByClientId({ serviceConfig, clientId });
    return hasAppSuccessPage(app);
  } catch (error) {
    logger.warn("Could not load the application to decide on the success page", { clientId, error });
    return false;
  }
}

/**
 * Same as {@link needsAppSuccessPageForClient}, for a login request ID (`oidc_<id>`).
 * Returns false for SAML and device requests, and for OIDC requests that can no longer
 * be loaded (for example because they were already completed).
 */
export async function needsAppSuccessPage({
  serviceConfig,
  requestId,
}: {
  serviceConfig: ServiceConfig;
  requestId: string;
}): Promise<boolean> {
  if (!requestId?.startsWith("oidc_")) {
    return false;
  }
  try {
    const { authRequest } = await getAuthRequest({
      serviceConfig,
      authRequestId: requestId.replace("oidc_", ""),
    });
    if (!authRequest?.clientId) {
      return false;
    }
    return needsAppSuccessPageForClient({ serviceConfig, clientId: authRequest.clientId });
  } catch (error) {
    logger.warn("Could not load the auth request to decide on the success page", { requestId, error });
    return false;
  }
}

/**
 * The signed-in page in its app success mode: it shows a button that completes the
 * request and redirects to the application (see `app/(login)/signedin/continue/route.ts`).
 */
export function buildAppSuccessPageUrl({
  requestId,
  sessionId,
  organization,
}: {
  requestId: string;
  sessionId: string;
  organization?: string;
}): string {
  const params = new URLSearchParams({ requestId, sessionId });
  if (organization) {
    params.append("organization", organization);
  }
  return `/signedin?${params.toString()}`;
}

/** Cookie that lets the user tap "Continue" again after the browser blocked the first redirect. */
export const APP_REDIRECT_COOKIE_NAME = "zitadel.app-redirect";
// Long enough for a second tap, well below the lifetime of an authorization code.
export const APP_REDIRECT_COOKIE_MAX_AGE_SECONDS = 120;

/**
 * Serializes the callback URL of a completed request together with a signed proof that binds
 * it to the request and the session. Only the continue endpoint reads it back.
 */
export function createAppRedirectCookieValue(
  { requestId, sessionId, url }: { requestId: string; sessionId: string; url: string },
  now: number = Date.now(),
): string {
  const proof = createSignedProof("app-redirect", [requestId, sessionId, url], APP_REDIRECT_COOKIE_MAX_AGE_SECONDS, now);
  return JSON.stringify({ requestId, url, proof });
}

/**
 * Returns the stored callback URL if the cookie was issued for this request and session,
 * is unexpired and untampered. Otherwise undefined.
 */
export function readAppRedirectCookieValue(
  value: string | undefined,
  { requestId, sessionId }: { requestId: string; sessionId: string },
  now: number = Date.now(),
): string | undefined {
  if (!value) {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(value);
    if (!parsed || typeof parsed !== "object") {
      return undefined;
    }
    const { requestId: storedRequestId, url, proof } = parsed as Record<string, unknown>;
    if (storedRequestId !== requestId || typeof url !== "string" || typeof proof !== "string") {
      return undefined;
    }
    return isSignedProofValid("app-redirect", proof, [requestId, sessionId, url], now) ? url : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Unlike server actions, route handlers get no origin check from Next.js. The session cookies are
 * SameSite=Lax by default, which already keeps them out of a cross-site POST, but with iframe
 * embedding they are SameSite=None, so the origin is checked here as well.
 */
export function isSameOriginRequest(request: NextRequest): boolean {
  const fetchSite = request.headers.get("sec-fetch-site");
  if (fetchSite) {
    return fetchSite === "same-origin";
  }

  const origin = request.headers.get("origin");
  if (!origin) {
    return false;
  }
  try {
    return new URL(origin).host === getPublicHost(request.headers);
  } catch {
    return false;
  }
}

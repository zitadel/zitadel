import "server-only";

import { createLogger } from "@/lib/server/logger";
import { createSignedProof, isSignedProofValid } from "@/lib/server/signed-proof";
import { getApplicationByClientId, getAuthRequest, ServiceConfig } from "@/lib/server/zitadel";
import { Application } from "@zitadel/proto/zitadel/application/v2/application_pb";
import { OIDCApplicationType } from "@zitadel/proto/zitadel/application/v2/oidc_pb";
import { Prompt } from "@zitadel/proto/zitadel/oidc/v2/authorization_pb";
import { cookies } from "next/headers";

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
 * Returns false for SAML and device requests, for prompt=none, and for OIDC requests that
 * cannot be loaded. Call it before `createCallback`: an implicit flow request is completed
 * by the callback and can no longer be loaded afterwards.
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
    // prompt=none must not show any UI, so it gets the direct redirect like in the Go login.
    if (!authRequest?.clientId || authRequest.prompt.includes(Prompt.NONE)) {
      return false;
    }
    return needsAppSuccessPageForClient({ serviceConfig, clientId: authRequest.clientId });
  } catch (error) {
    logger.warn("Could not load the auth request to decide on the success page", { requestId, error });
    return false;
  }
}

/**
 * The signed-in page in its app success mode: it reads the callback URL from the app redirect
 * cookie and shows it as a link to the application.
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

/**
 * Carries the callback URL of a completed request to the success page, so the URL (which holds
 * the authorization code) never appears in a URL, the history or a log. httpOnly, scoped to the
 * signed-in page, and short-lived. One cookie per request, so logins in several tabs at the same
 * time keep their own callback URL.
 */
const APP_REDIRECT_COOKIE_PREFIX = "zitadel.app-redirect.";
// Login request IDs are `oidc_` followed by the auth request ID; anything else cannot name a cookie.
const APP_REDIRECT_REQUEST_ID_PATTERN = /^oidc_[A-Za-z0-9_-]{1,128}$/;

/** The name of the app redirect cookie of a login request, or undefined for an invalid request ID. */
export function appRedirectCookieName(requestId: string): string | undefined {
  return APP_REDIRECT_REQUEST_ID_PATTERN.test(requestId) ? `${APP_REDIRECT_COOKIE_PREFIX}${requestId}` : undefined;
}
// Long enough to tap the link again or reload the page, below the lifetime of an authorization code.
export const APP_REDIRECT_COOKIE_MAX_AGE_SECONDS = 300;
// Browsers drop cookies over 4096 bytes (name, value and attributes). A callback URL with a very
// long state would not reach the page, so such requests keep the direct redirect.
const APP_REDIRECT_COOKIE_MAX_VALUE_LENGTH = 3500;

/**
 * Serializes the callback URL of a completed request together with a signed proof that binds
 * it to the request and the session. Only the signed-in page reads it back.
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

type AppRedirectCookie = {
  name: string;
  value: string;
  httpOnly: true;
  path: string;
  sameSite: "lax";
  secure: boolean;
  maxAge: number;
};

/**
 * The app redirect cookie for a completed request, or undefined if the callback URL is too
 * long to be stored or the request ID is invalid (the caller then redirects to the application
 * directly).
 */
export function buildAppRedirectCookie(
  binding: { requestId: string; sessionId: string; url: string },
  now: number = Date.now(),
): AppRedirectCookie | undefined {
  const name = appRedirectCookieName(binding.requestId);
  if (!name) {
    return undefined;
  }
  let value: string;
  try {
    value = createAppRedirectCookieValue(binding, now);
  } catch (error) {
    // e.g. no signing secret configured: never fail a completed request because of the page
    logger.warn("Could not sign the app redirect cookie, redirecting directly", { requestId: binding.requestId, error });
    return undefined;
  }
  if (encodeURIComponent(value).length > APP_REDIRECT_COOKIE_MAX_VALUE_LENGTH) {
    logger.warn("Callback URL too long for the app success page, redirecting directly", {
      requestId: binding.requestId,
    });
    return undefined;
  }
  const basePath = process.env.NEXT_PUBLIC_BASE_PATH || "";
  return {
    name,
    value,
    httpOnly: true,
    path: `${basePath}/signedin`,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    maxAge: APP_REDIRECT_COOKIE_MAX_AGE_SECONDS,
  };
}

/**
 * For server actions: stores the callback URL for the success page and returns the page's URL,
 * or undefined if the URL cannot be stored.
 */
export async function setAppRedirectCookie({
  requestId,
  sessionId,
  organization,
  url,
}: {
  requestId: string;
  sessionId: string;
  organization?: string;
  url: string;
}): Promise<string | undefined> {
  const cookie = buildAppRedirectCookie({ requestId, sessionId, url });
  if (!cookie) {
    return undefined;
  }
  (await cookies()).set(cookie);
  return buildAppSuccessPageUrl({ requestId, sessionId, organization });
}

/** For the signed-in page: the stored callback URL for this request and session, if any. */
export async function getAppRedirectUrl(binding: { requestId: string; sessionId: string }): Promise<string | undefined> {
  const name = appRedirectCookieName(binding.requestId);
  if (!name) {
    return undefined;
  }
  return readAppRedirectCookieValue((await cookies()).get(name)?.value, binding);
}

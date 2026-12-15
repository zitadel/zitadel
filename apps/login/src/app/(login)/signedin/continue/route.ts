import { isExternalUrl, isSafeRedirectUri } from "@/lib/client-utils";
import {
  APP_REDIRECT_COOKIE_MAX_AGE_SECONDS,
  APP_REDIRECT_COOKIE_NAME,
  buildAppSuccessPageUrl,
  createAppRedirectCookieValue,
  isSameOriginRequest,
  readAppRedirectCookieValue,
} from "@/lib/server/app-success-page";
import { completeAuthFlow } from "@/lib/server/auth-flow";
import { createLogger } from "@/lib/server/logger";
import { constructUrl } from "@/lib/server/service-url";
import { NextRequest, NextResponse } from "next/server";

export const dynamic = "force-dynamic";
export const revalidate = false;
export const fetchCache = "default-no-store";

const logger = createLogger("app-success-continue");

function redirectSeeOther(url: string | URL): NextResponse {
  const response = NextResponse.redirect(url, 303);
  response.headers.set("Cache-Control", "no-store");
  return response;
}

/**
 * Completes the OIDC request from the success page of a native app and redirects to the app.
 * The form post is a user gesture (or the page's single auto-submit), so the browser lets the
 * redirect open the app, like the form of the Go login's success page.
 */
export async function POST(request: NextRequest) {
  if (!isSameOriginRequest(request)) {
    logger.warn("Rejected cross-origin request to the app success continue endpoint");
    return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
  }

  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }

  const requestId = formData.get("requestId");
  const sessionId = formData.get("sessionId");
  const organization = formData.get("organization");

  if (typeof requestId !== "string" || !requestId.startsWith("oidc_") || typeof sessionId !== "string" || !sessionId) {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }

  // A second tap: the request was already completed by an earlier post from this browser,
  // but the browser did not open the app. Send the same callback again.
  const storedUrl = readAppRedirectCookieValue(request.cookies.get(APP_REDIRECT_COOKIE_NAME)?.value, {
    requestId,
    sessionId,
  });
  if (storedUrl && isSafeRedirectUri(storedUrl)) {
    return redirectSeeOther(storedUrl);
  }

  const result = await completeAuthFlow({ sessionId, requestId }, { skipAppSuccessPage: true });

  if ("redirect" in result && result.redirect) {
    if (!isExternalUrl(result.redirect)) {
      // e.g. re-authentication, or the signed-in page when the request was already handled
      return redirectSeeOther(constructUrl(request, result.redirect));
    }

    if (!isSafeRedirectUri(result.redirect)) {
      logger.warn("Blocked unsafe OIDC callback URL on the app success page");
      return NextResponse.json({ error: "Unsafe redirect URI was blocked" }, { status: 400 });
    }

    const response = redirectSeeOther(result.redirect);
    const basePath = process.env.NEXT_PUBLIC_BASE_PATH || "";
    response.cookies.set({
      name: APP_REDIRECT_COOKIE_NAME,
      value: createAppRedirectCookieValue({ requestId, sessionId, url: result.redirect }),
      httpOnly: true,
      path: `${basePath}/signedin/continue`,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      maxAge: APP_REDIRECT_COOKIE_MAX_AGE_SECONDS,
    });
    return response;
  }

  logger.warn("Could not complete the request from the app success page", {
    error: "error" in result ? result.error : "unexpected result",
  });

  const errorUrl = constructUrl(
    request,
    buildAppSuccessPageUrl({
      requestId,
      sessionId,
      organization: typeof organization === "string" && organization ? organization : undefined,
    }),
  );
  errorUrl.searchParams.set("error", "app-redirect");
  return redirectSeeOther(errorUrl);
}

import {
  APP_REDIRECT_COOKIE_MAX_AGE_SECONDS,
  buildAppSuccessPageUrl,
  createAppRedirectCookieValue,
  hasAppSuccessPage,
  isSameOriginRequest,
  needsAppSuccessPage,
  needsAppSuccessPageForClient,
  readAppRedirectCookieValue,
} from "@/lib/server/app-success-page";
import * as zitadelModule from "@/lib/server/zitadel";
import { OIDCApplicationType } from "@zitadel/proto/zitadel/application/v2/oidc_pb";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/server/zitadel");

const serviceConfig = { baseUrl: "https://zitadel.example.com" };

function oidcApp(applicationType: OIDCApplicationType, skipNativeAppSuccessPage = false) {
  return {
    configuration: { case: "oidcConfiguration", value: { applicationType, skipNativeAppSuccessPage } },
  } as any;
}

describe("hasAppSuccessPage", () => {
  it("is true for a native app without the skip flag", () => {
    expect(hasAppSuccessPage(oidcApp(OIDCApplicationType.OIDC_APP_TYPE_NATIVE))).toBe(true);
  });

  it("is false for a native app with the skip flag", () => {
    expect(hasAppSuccessPage(oidcApp(OIDCApplicationType.OIDC_APP_TYPE_NATIVE, true))).toBe(false);
  });

  it.each([
    ["web", oidcApp(OIDCApplicationType.OIDC_APP_TYPE_WEB)],
    ["user agent", oidcApp(OIDCApplicationType.OIDC_APP_TYPE_USER_AGENT)],
    ["API", { configuration: { case: "apiConfiguration", value: {} } }],
    ["missing", null],
  ])("is false for a %s app", (_, app) => {
    expect(hasAppSuccessPage(app as any)).toBe(false);
  });
});

describe("needsAppSuccessPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("looks up the application of the auth request", async () => {
    vi.mocked(zitadelModule.getAuthRequest).mockResolvedValue({ authRequest: { clientId: "client-1" } } as any);
    vi.mocked(zitadelModule.getApplicationByClientId).mockResolvedValue(oidcApp(OIDCApplicationType.OIDC_APP_TYPE_NATIVE));

    await expect(needsAppSuccessPage({ serviceConfig, requestId: "oidc_123" })).resolves.toBe(true);
    expect(zitadelModule.getAuthRequest).toHaveBeenCalledWith({ serviceConfig, authRequestId: "123" });
    expect(zitadelModule.getApplicationByClientId).toHaveBeenCalledWith({ serviceConfig, clientId: "client-1" });
  });

  it.each(["saml_123", "device_123", ""])("is false for request %j without a lookup", async (requestId) => {
    await expect(needsAppSuccessPage({ serviceConfig, requestId })).resolves.toBe(false);
    expect(zitadelModule.getAuthRequest).not.toHaveBeenCalled();
  });

  it("falls back to the direct redirect when the auth request cannot be loaded", async () => {
    vi.mocked(zitadelModule.getAuthRequest).mockRejectedValue(new Error("not found"));

    await expect(needsAppSuccessPage({ serviceConfig, requestId: "oidc_123" })).resolves.toBe(false);
  });

  it("falls back to the direct redirect when the application cannot be loaded", async () => {
    vi.mocked(zitadelModule.getApplicationByClientId).mockRejectedValue(new Error("permission denied"));

    await expect(needsAppSuccessPageForClient({ serviceConfig, clientId: "client-1" })).resolves.toBe(false);
  });
});

describe("buildAppSuccessPageUrl", () => {
  it("builds the signed-in page URL", () => {
    expect(buildAppSuccessPageUrl({ requestId: "oidc_1", sessionId: "s1", organization: "o1" })).toBe(
      "/signedin?requestId=oidc_1&sessionId=s1&organization=o1",
    );
    expect(buildAppSuccessPageUrl({ requestId: "oidc_1", sessionId: "s1" })).toBe("/signedin?requestId=oidc_1&sessionId=s1");
  });
});

describe("app redirect cookie", () => {
  const binding = { requestId: "oidc_1", sessionId: "s1" };
  const url = "com.example.app://callback?code=abc";

  beforeEach(() => {
    vi.stubEnv("ZITADEL_SESSION_COOKIE_SECRET", "test-session-cookie-secret-at-least-32-chars");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("returns the URL for the same request and session", () => {
    expect(readAppRedirectCookieValue(createAppRedirectCookieValue({ ...binding, url }), binding)).toBe(url);
  });

  it("rejects another request or session", () => {
    const value = createAppRedirectCookieValue({ ...binding, url });
    expect(readAppRedirectCookieValue(value, { ...binding, requestId: "oidc_2" })).toBeUndefined();
    expect(readAppRedirectCookieValue(value, { ...binding, sessionId: "s2" })).toBeUndefined();
  });

  it("rejects a changed URL", () => {
    const value = JSON.parse(createAppRedirectCookieValue({ ...binding, url }));
    value.url = "https://evil.example.com";
    expect(readAppRedirectCookieValue(JSON.stringify(value), binding)).toBeUndefined();
  });

  it("rejects an expired value", () => {
    const now = Date.now();
    const value = createAppRedirectCookieValue({ ...binding, url }, now);
    expect(
      readAppRedirectCookieValue(value, binding, now + (APP_REDIRECT_COOKIE_MAX_AGE_SECONDS + 1) * 1000),
    ).toBeUndefined();
  });

  it.each([undefined, "", "not json", "null", "{}"])("rejects %j", (value) => {
    expect(readAppRedirectCookieValue(value, binding)).toBeUndefined();
  });
});

describe("isSameOriginRequest", () => {
  function request(headers: Record<string, string>) {
    return new NextRequest("https://login.example.com/signedin/continue", {
      method: "POST",
      headers: { host: "login.example.com", ...headers },
    });
  }

  it("accepts a same-origin fetch", () => {
    expect(isSameOriginRequest(request({ "sec-fetch-site": "same-origin" }))).toBe(true);
  });

  it.each(["cross-site", "same-site", "none"])("rejects sec-fetch-site %s", (site) => {
    expect(isSameOriginRequest(request({ "sec-fetch-site": site, origin: "https://login.example.com" }))).toBe(false);
  });

  it("falls back to the origin header", () => {
    expect(isSameOriginRequest(request({ origin: "https://login.example.com" }))).toBe(true);
    expect(isSameOriginRequest(request({ origin: "https://evil.example.com" }))).toBe(false);
    expect(isSameOriginRequest(request({ origin: "null" }))).toBe(false);
  });

  it("rejects a request without origin information", () => {
    expect(isSameOriginRequest(request({}))).toBe(false);
  });
});

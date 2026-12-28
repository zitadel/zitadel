import {
  APP_REDIRECT_COOKIE_MAX_AGE_SECONDS,
  appRedirectCookieName,
  buildAppRedirectCookie,
  buildAppSuccessPageUrl,
  createAppRedirectCookieValue,
  hasAppSuccessPage,
  needsAppSuccessPage,
  needsAppSuccessPageForClient,
  readAppRedirectCookieValue,
} from "@/lib/server/app-success-page";
import * as zitadelModule from "@/lib/server/zitadel";
import { OIDCApplicationType } from "@zitadel/proto/zitadel/application/v2/oidc_pb";
import { Prompt } from "@zitadel/proto/zitadel/oidc/v2/authorization_pb";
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
    vi.mocked(zitadelModule.getAuthRequest).mockResolvedValue({ authRequest: { clientId: "client-1", prompt: [] } } as any);
    vi.mocked(zitadelModule.getApplicationByClientId).mockResolvedValue(oidcApp(OIDCApplicationType.OIDC_APP_TYPE_NATIVE));

    await expect(needsAppSuccessPage({ serviceConfig, requestId: "oidc_123" })).resolves.toBe(true);
    expect(zitadelModule.getAuthRequest).toHaveBeenCalledWith({ serviceConfig, authRequestId: "123" });
    expect(zitadelModule.getApplicationByClientId).toHaveBeenCalledWith({ serviceConfig, clientId: "client-1" });
  });

  it("is false for prompt=none, which must not show any UI", async () => {
    vi.mocked(zitadelModule.getAuthRequest).mockResolvedValue({
      authRequest: { clientId: "client-1", prompt: [Prompt.NONE] },
    } as any);
    vi.mocked(zitadelModule.getApplicationByClientId).mockResolvedValue(oidcApp(OIDCApplicationType.OIDC_APP_TYPE_NATIVE));

    await expect(needsAppSuccessPage({ serviceConfig, requestId: "oidc_123" })).resolves.toBe(false);
    expect(zitadelModule.getApplicationByClientId).not.toHaveBeenCalled();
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

  it("is an httpOnly cookie scoped to the signed-in page under the base path", () => {
    vi.stubEnv("NEXT_PUBLIC_BASE_PATH", "/ui/v2/login");

    const cookie = buildAppRedirectCookie({ ...binding, url });

    expect(cookie).toMatchObject({
      name: `zitadel.app-redirect.${binding.requestId}`,
      httpOnly: true,
      path: "/ui/v2/login/signedin",
      sameSite: "lax",
      maxAge: APP_REDIRECT_COOKIE_MAX_AGE_SECONDS,
    });
    expect(readAppRedirectCookieValue(cookie!.value, binding)).toBe(url);
  });

  it("is named per request, so parallel logins keep their own callback URL", () => {
    const other = buildAppRedirectCookie({ requestId: "oidc_other", sessionId: binding.sessionId, url });

    expect(other?.name).toBe("zitadel.app-redirect.oidc_other");
    expect(other?.name).not.toBe(buildAppRedirectCookie({ ...binding, url })?.name);
  });

  it.each(["saml_1", "oidc_", "oidc_a;b", "oidc_a=b", `oidc_${"1".repeat(200)}`])(
    "has no name for the invalid request ID %j",
    (requestId) => {
      expect(appRedirectCookieName(requestId)).toBeUndefined();
      expect(buildAppRedirectCookie({ requestId, sessionId: binding.sessionId, url })).toBeUndefined();
    },
  );

  it("is not built without a signing secret, so the caller redirects directly", () => {
    vi.stubEnv("ZITADEL_SESSION_COOKIE_SECRET", "");
    vi.stubEnv("ZITADEL_SERVICE_USER_TOKEN", "");
    vi.stubEnv("SYSTEM_USER_PRIVATE_KEY", "");
    vi.stubEnv("SYSTEM_USER_PRIVATE_KEY_FILE", "");
    vi.stubEnv("ZITADEL_LOGINCLIENT_KEYFILE", "");

    expect(buildAppRedirectCookie({ ...binding, url })).toBeUndefined();
  });

  it("is not built for a callback URL too long for a cookie", () => {
    expect(buildAppRedirectCookie({ ...binding, url: `${url}&state=${"x".repeat(4000)}` })).toBeUndefined();
  });
});

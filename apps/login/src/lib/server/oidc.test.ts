import * as loginnameModule from "@/lib/actions/loginname";
import { readAppRedirectCookieValue } from "@/lib/server/app-success-page";
import { loginWithOIDCAndSession } from "@/lib/server/oidc";
import * as sessionModule from "@/lib/server/session";
import * as zitadelModule from "@/lib/server/zitadel";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const cookieSet = vi.hoisted(() => vi.fn());
vi.mock("next/headers", () => ({ cookies: async () => ({ set: cookieSet }) }));
vi.mock("@/lib/server/session");
vi.mock("@/lib/server/zitadel");
vi.mock("@/lib/actions/loginname");
vi.mock("@/lib/server/grpc/interceptors/error-classification", () => ({
  isClassifiedError: (error: unknown): boolean =>
    typeof error === "object" && error !== null && "code" in error && typeof (error as any).code === "number",
}));

vi.mock("@zitadel/client", () => ({
  Code: { FailedPrecondition: 9 },
  ConnectError: class MockConnectError extends Error {
    code: number;
    constructor(msg: string, code: number) {
      super(msg);
      this.code = code;
    }
  },
  create: vi.fn(),
}));

describe("loginWithOIDCAndSession", () => {
  const mockServiceUrl = "https://zitadel.example.com";
  const mockAuthRequest = "auth-123";
  const mockSessionId = "session-123";

  let mockSessions: any[];
  let mockCookies: any[];

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});

    mockSessions = [
      {
        id: mockSessionId,
        factors: {
          user: {
            id: "user-123",
            loginName: "test@example.com",
            organizationId: "org-123",
          },
          password: {
            verifiedAt: { seconds: BigInt(Math.floor(Date.now() / 1000)) },
          },
        },
      },
    ];

    mockCookies = [
      {
        id: mockSessionId,
        token: "token-123",
        loginName: "test@example.com",
        creationTs: new Date().toISOString(),
        expirationTs: new Date(Date.now() + 3600000).toISOString(),
        changeTs: new Date().toISOString(),
      },
    ];
  });

  it("should redirect to callback URL when session is valid", async () => {
    vi.mocked(sessionModule.getSessionValidity).mockResolvedValue({ valid: true });
    vi.mocked(zitadelModule.createCallback).mockResolvedValue({
      callbackUrl: "https://app.example.com/callback",
    } as any);

    const result = await loginWithOIDCAndSession({
      serviceUrl: mockServiceUrl,
      authRequest: mockAuthRequest,
      sessionId: mockSessionId,
      sessions: mockSessions,
      sessionCookies: mockCookies,
    });

    expect(result).toEqual({ redirect: "https://app.example.com/callback" });
  });

  it("should redirect to re-authenticate when session is invalid", async () => {
    vi.mocked(sessionModule.getSessionValidity).mockResolvedValue({ valid: false });
    vi.mocked(loginnameModule.sendLoginname).mockResolvedValue({
      redirect: "/password",
    });

    const result = await loginWithOIDCAndSession({
      serviceUrl: mockServiceUrl,
      authRequest: mockAuthRequest,
      sessionId: mockSessionId,
      sessions: mockSessions,
      sessionCookies: mockCookies,
    });

    expect(result).toEqual({ redirect: "/password" });
    expect(loginnameModule.sendLoginname).toHaveBeenCalledWith({
      loginName: "test@example.com",
      organization: "org-123",
      requestId: `oidc_${mockAuthRequest}`,
    });
  });

  it("should ask for a required password change after a recent second factor", async () => {
    vi.mocked(sessionModule.getSessionValidity).mockResolvedValue({ valid: false, passwordChange: true });

    const result = (await loginWithOIDCAndSession({
      serviceUrl: mockServiceUrl,
      authRequest: mockAuthRequest,
      sessionId: mockSessionId,
      sessions: mockSessions,
      sessionCookies: mockCookies,
    })) as { redirect: string };

    expect(result.redirect).toMatch(/^\/password\/change\?/);
    expect(new URLSearchParams(result.redirect.split("?")[1]).get("requestId")).toBe(`oidc_${mockAuthRequest}`);
    expect(loginnameModule.sendLoginname).not.toHaveBeenCalled();
    expect(zitadelModule.createCallback).not.toHaveBeenCalled();
  });

  it("should re-authenticate for a required password change when the second factor is old", async () => {
    vi.mocked(sessionModule.getSessionValidity).mockResolvedValue({ valid: false, passwordChange: false });
    vi.mocked(loginnameModule.sendLoginname).mockResolvedValue({ redirect: "/password" });

    const result = await loginWithOIDCAndSession({
      serviceUrl: mockServiceUrl,
      authRequest: mockAuthRequest,
      sessionId: mockSessionId,
      sessions: mockSessions,
      sessionCookies: mockCookies,
    });

    expect(result).toEqual({ redirect: "/password" });
    expect(zitadelModule.createCallback).not.toHaveBeenCalled();
  });

  it("should send the user to change the password when a password change is pending", async () => {
    vi.mocked(sessionModule.getSessionValidity).mockResolvedValue({ valid: false });
    vi.mocked(sessionModule.getPendingPasswordChange).mockResolvedValueOnce({
      redirect: "/password/change?loginName=test%40example.com",
    });

    const result = await loginWithOIDCAndSession({
      serviceUrl: mockServiceUrl,
      authRequest: mockAuthRequest,
      sessionId: mockSessionId,
      sessions: mockSessions,
      sessionCookies: mockCookies,
    });

    expect(result).toEqual({ redirect: "/password/change?loginName=test%40example.com" });
    expect(sessionModule.getPendingPasswordChange).toHaveBeenCalledWith(
      expect.objectContaining({ session: mockSessions[0], requestId: `oidc_${mockAuthRequest}` }),
    );
    expect(loginnameModule.sendLoginname).not.toHaveBeenCalled();
    expect(zitadelModule.createCallback).not.toHaveBeenCalled();
  });

  it.each([
    ["undefined", undefined],
    ["an error", { error: "errors.localAuthenticationNotAllowed" }],
  ])("should not create a callback for an invalid session when re-authentication returns %s", async (_, response) => {
    vi.mocked(sessionModule.getSessionValidity).mockResolvedValue({ valid: false });
    vi.mocked(loginnameModule.sendLoginname).mockResolvedValue(response as any);

    const result = await loginWithOIDCAndSession({
      serviceUrl: mockServiceUrl,
      authRequest: mockAuthRequest,
      sessionId: mockSessionId,
      sessions: mockSessions,
      sessionCookies: mockCookies,
    });

    expect(result).toEqual({ error: "Session not found or invalid" });
    expect(zitadelModule.createCallback).not.toHaveBeenCalled();
  });

  it("should pass SAML data of an upstream IDP through for an invalid session", async () => {
    const samlData = { url: "https://idp.example.com/saml", fields: { SAMLRequest: "abc" } };
    vi.mocked(sessionModule.getSessionValidity).mockResolvedValue({ valid: false });
    vi.mocked(loginnameModule.sendLoginname).mockResolvedValue({ samlData });

    const result = await loginWithOIDCAndSession({
      serviceUrl: mockServiceUrl,
      authRequest: mockAuthRequest,
      sessionId: mockSessionId,
      sessions: mockSessions,
      sessionCookies: mockCookies,
    });

    expect(result).toEqual({ samlData });
    expect(zitadelModule.createCallback).not.toHaveBeenCalled();
  });

  it("should not create a callback for an invalid session without a user factor", async () => {
    vi.mocked(sessionModule.getSessionValidity).mockResolvedValue({ valid: false });

    const result = await loginWithOIDCAndSession({
      serviceUrl: mockServiceUrl,
      authRequest: mockAuthRequest,
      sessionId: mockSessionId,
      sessions: [{ id: mockSessionId, factors: {} }],
      sessionCookies: mockCookies,
    });

    expect(result).toEqual({ error: "Session not found or invalid" });
    expect(loginnameModule.sendLoginname).not.toHaveBeenCalled();
    expect(zitadelModule.createCallback).not.toHaveBeenCalled();
  });

  it("should return error when session not found", async () => {
    const result = await loginWithOIDCAndSession({
      serviceUrl: mockServiceUrl,
      authRequest: mockAuthRequest,
      sessionId: "nonexistent",
      sessions: mockSessions,
      sessionCookies: mockCookies,
    });

    expect(result).toEqual({ error: "Session not found or invalid" });
  });

  it("should return error when cookie not found", async () => {
    vi.mocked(sessionModule.getSessionValidity).mockResolvedValue({ valid: true });

    const result = await loginWithOIDCAndSession({
      serviceUrl: mockServiceUrl,
      authRequest: mockAuthRequest,
      sessionId: mockSessionId,
      sessions: mockSessions,
      sessionCookies: [],
    });

    expect(result).toEqual({ error: "Session not found or invalid" });
  });

  it("should handle error code 9 with default redirect", async () => {
    const { ConnectError } = await import("@zitadel/client");
    vi.mocked(sessionModule.getSessionValidity).mockResolvedValue({ valid: true });
    vi.mocked(zitadelModule.createCallback).mockRejectedValue(new ConnectError("already handled", 9));
    vi.mocked(zitadelModule.getLoginSettings).mockResolvedValue({
      defaultRedirectUri: "https://default.example.com",
    } as any);

    const result = await loginWithOIDCAndSession({
      serviceUrl: mockServiceUrl,
      authRequest: mockAuthRequest,
      sessionId: mockSessionId,
      sessions: mockSessions,
      sessionCookies: mockCookies,
    });

    expect(result).toEqual({ redirect: "https://default.example.com" });
  });

  it("should redirect to /signedin when error code 9 and no default URI", async () => {
    const { ConnectError } = await import("@zitadel/client");
    vi.mocked(sessionModule.getSessionValidity).mockResolvedValue({ valid: true });
    vi.mocked(zitadelModule.createCallback).mockRejectedValue(new ConnectError("already handled", 9));
    vi.mocked(zitadelModule.getLoginSettings).mockResolvedValue({} as any);

    const result = await loginWithOIDCAndSession({
      serviceUrl: mockServiceUrl,
      authRequest: mockAuthRequest,
      sessionId: mockSessionId,
      sessions: mockSessions,
      sessionCookies: mockCookies,
    });

    expect(result).toHaveProperty("redirect");
    if ("redirect" in result) {
      expect(result.redirect).toContain("/signedin");
      expect(result.redirect).toContain("loginName=test%40example.com");
      expect(result.redirect).toContain("organization=org-123");
    }
  });

  it("should return unknown error for non-code-9 errors", async () => {
    vi.mocked(sessionModule.getSessionValidity).mockResolvedValue({ valid: true });
    vi.mocked(zitadelModule.createCallback).mockRejectedValue({
      code: 13,
      message: "Internal error",
    });

    const result = await loginWithOIDCAndSession({
      serviceUrl: mockServiceUrl,
      authRequest: mockAuthRequest,
      sessionId: mockSessionId,
      sessions: mockSessions,
      sessionCookies: mockCookies,
    });

    expect(result).toEqual({ error: "Unknown error occurred" });
  });

  it("should reject javascript: defaultRedirectUri in FailedPrecondition path (XSS prevention)", async () => {
    const { ConnectError } = await import("@zitadel/client");
    vi.mocked(sessionModule.getSessionValidity).mockResolvedValue({ valid: true });
    vi.mocked(zitadelModule.createCallback).mockRejectedValue(new ConnectError("already handled", 9));
    vi.mocked(zitadelModule.getLoginSettings).mockResolvedValue({
      defaultRedirectUri: "javascript:alert(document.cookie)",
    } as any);

    const result = await loginWithOIDCAndSession({
      serviceUrl: mockServiceUrl,
      authRequest: mockAuthRequest,
      sessionId: mockSessionId,
      sessions: mockSessions,
      sessionCookies: mockCookies,
    });

    // Should NOT redirect to the javascript: URI — must fall back to /signedin
    expect(result).toHaveProperty("redirect");
    if ("redirect" in result) {
      expect(result.redirect).not.toContain("javascript:");
      expect(result.redirect).toContain("/signedin");
    }
  });

  it("should reject data: defaultRedirectUri in FailedPrecondition path (XSS prevention)", async () => {
    const { ConnectError } = await import("@zitadel/client");
    vi.mocked(sessionModule.getSessionValidity).mockResolvedValue({ valid: true });
    vi.mocked(zitadelModule.createCallback).mockRejectedValue(new ConnectError("already handled", 9));
    vi.mocked(zitadelModule.getLoginSettings).mockResolvedValue({
      defaultRedirectUri: "data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==",
    } as any);

    const result = await loginWithOIDCAndSession({
      serviceUrl: mockServiceUrl,
      authRequest: mockAuthRequest,
      sessionId: mockSessionId,
      sessions: mockSessions,
      sessionCookies: mockCookies,
    });

    // Should NOT redirect to the data: URI — must fall back to /signedin
    expect(result).toHaveProperty("redirect");
    if ("redirect" in result) {
      expect(result.redirect).not.toContain("data:");
      expect(result.redirect).toContain("/signedin");
    }
  });

  describe("native app success page", () => {
    const nativeApp = {
      configuration: {
        case: "oidcConfiguration",
        value: { applicationType: 2, skipNativeAppSuccessPage: false },
      },
    } as any;
    const callbackUrl = "com.example.app://callback?code=abc";

    beforeEach(() => {
      vi.stubEnv("ZITADEL_SESSION_COOKIE_SECRET", "test-session-cookie-secret-at-least-32-chars");
      vi.mocked(sessionModule.getSessionValidity).mockResolvedValue({ valid: true });
      vi.mocked(zitadelModule.getAuthRequest).mockResolvedValue({
        authRequest: { clientId: "client-1", prompt: [] },
      } as any);
      vi.mocked(zitadelModule.createCallback).mockResolvedValue({ callbackUrl } as any);
    });

    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it("completes the request and sends a native app to the success page with the callback in a cookie", async () => {
      vi.mocked(zitadelModule.getApplicationByClientId).mockResolvedValue(nativeApp);

      const result = await loginWithOIDCAndSession({
        serviceConfig: { baseUrl: mockServiceUrl },
        authRequest: mockAuthRequest,
        sessionId: mockSessionId,
        sessions: mockSessions,
        sessionCookies: mockCookies,
      });

      expect(result).toEqual({
        redirect: `/signedin?requestId=oidc_${mockAuthRequest}&sessionId=${mockSessionId}&organization=org-123`,
      });
      expect(zitadelModule.createCallback).toHaveBeenCalled();
      expect(zitadelModule.getApplicationByClientId).toHaveBeenCalledWith(expect.objectContaining({ clientId: "client-1" }));
      expect(cookieSet).toHaveBeenCalledTimes(1);
      const cookie = cookieSet.mock.calls[0][0];
      expect(cookie.name).toBe(`zitadel.app-redirect.oidc_${mockAuthRequest}`);
      expect(
        readAppRedirectCookieValue(cookie.value, { requestId: `oidc_${mockAuthRequest}`, sessionId: mockSessionId }),
      ).toBe(callbackUrl);
    });

    it("decides before the callback is created, since an implicit flow request is gone afterwards", async () => {
      vi.mocked(zitadelModule.getApplicationByClientId).mockResolvedValue(nativeApp);

      await loginWithOIDCAndSession({
        serviceConfig: { baseUrl: mockServiceUrl },
        authRequest: mockAuthRequest,
        sessionId: mockSessionId,
        sessions: mockSessions,
        sessionCookies: mockCookies,
      });

      const lookupOrder = vi.mocked(zitadelModule.getAuthRequest).mock.invocationCallOrder[0];
      const callbackOrder = vi.mocked(zitadelModule.createCallback).mock.invocationCallOrder[0];
      expect(lookupOrder).toBeLessThan(callbackOrder);
    });

    it("redirects directly when the native app skips the success page", async () => {
      vi.mocked(zitadelModule.getApplicationByClientId).mockResolvedValue({
        configuration: {
          case: "oidcConfiguration",
          value: { applicationType: 2, skipNativeAppSuccessPage: true },
        },
      } as any);

      const result = await loginWithOIDCAndSession({
        serviceConfig: { baseUrl: mockServiceUrl },
        authRequest: mockAuthRequest,
        sessionId: mockSessionId,
        sessions: mockSessions,
        sessionCookies: mockCookies,
      });

      expect(result).toEqual({ redirect: callbackUrl });
      expect(cookieSet).not.toHaveBeenCalled();
    });

    it("does not complete the request or show the page for an invalid session", async () => {
      vi.mocked(sessionModule.getSessionValidity).mockResolvedValue({ valid: false });
      vi.mocked(loginnameModule.sendLoginname).mockResolvedValue({ redirect: "/password" });
      vi.mocked(zitadelModule.getApplicationByClientId).mockResolvedValue(nativeApp);

      const result = await loginWithOIDCAndSession({
        serviceConfig: { baseUrl: mockServiceUrl },
        authRequest: mockAuthRequest,
        sessionId: mockSessionId,
        sessions: mockSessions,
        sessionCookies: mockCookies,
      });

      expect(result).toEqual({ redirect: "/password" });
      expect(zitadelModule.createCallback).not.toHaveBeenCalled();
      expect(cookieSet).not.toHaveBeenCalled();
    });
  });
});

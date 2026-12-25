import { resendVerification, sendVerification, verifyTOTP } from "@/lib/actions/verify";
import { trySendVerification } from "@/lib/server/verification-email";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { getSessionCookieByLoginName } from "@/lib/server/cookies";
import { getPublicHostWithProtocol } from "@/lib/server/host";
import { createSessionAndUpdateCookie } from "@/lib/server/session-cookie";
import {
  createInviteCode,
  getSession,
  getUserByID,
  listAuthenticationMethodTypes,
  verifyEmail,
  sendEmailCode as zitadelSendEmailCode,
} from "@/lib/server/zitadel";
import { cookies } from "next/headers";

// Mock dependencies
vi.mock("@/lib/server/zitadel", () => ({
  verifyEmail: vi.fn(),
  verifyInviteCode: vi.fn(),
  getUserByID: vi.fn(),
  getSession: vi.fn(),
  listAuthenticationMethodTypes: vi.fn(),
  getLoginSettings: vi.fn(),
  sendEmailCode: vi.fn(),
  createInviteCode: vi.fn(),
  verifyTOTPRegistration: vi.fn(),
}));

vi.mock("@/lib/server/session", () => ({
  loadMostRecentSession: vi.fn(),
}));

vi.mock("@/lib/server/enrollment-guard", () => ({
  getSetupAuthorizationError: vi.fn(),
}));

vi.mock("next/headers", () => ({
  headers: vi.fn(),
  cookies: vi.fn(),
}));

vi.mock("@/lib/server/cookies", () => ({
  getSessionCookieByLoginName: vi.fn(),
}));

vi.mock("@/lib/server/session-cookie", () => ({
  createSessionAndUpdateCookie: vi.fn(),
}));

vi.mock("@/lib/server/service-url", () => ({
  getServiceConfig: vi.fn(() => ({ serviceConfig: {} })),
}));

vi.mock("@/lib/server/verification-check", () => ({
  setUserVerificationCheckCookie: vi.fn(),
}));

vi.mock("@/lib/server/host", () => ({
  getPublicHostWithProtocol: vi.fn(() => "https://example.com"),
}));

vi.mock("@/lib/server/mail-request-proof", () => ({
  mailLinkRequestParams: vi.fn(async (requestId?: string) =>
    requestId ? `&requestId=${encodeURIComponent(requestId)}&mailId=MAIL-ID-12ch` : "",
  ),
}));

vi.mock("next-intl/server", () => ({
  getTranslations: vi.fn(() => (key: string) => key),
}));

describe("sendVerification", () => {
  let mockVerifyEmail: any;
  let mockGetUserByID: any;
  let mockGetSession: any;
  let mockListAuthenticationMethodTypes: any;
  let mockGetSessionCookieByLoginName: any;
  let mockCreateSessionAndUpdateCookie: any;
  let mockCookies: any;

  beforeEach(() => {
    mockVerifyEmail = verifyEmail;
    mockGetUserByID = getUserByID;
    mockGetSession = getSession;
    mockListAuthenticationMethodTypes = listAuthenticationMethodTypes;
    mockGetSessionCookieByLoginName = getSessionCookieByLoginName;
    mockCreateSessionAndUpdateCookie = createSessionAndUpdateCookie;
    mockCookies = cookies;

    // Default valid checking setup
    mockVerifyEmail.mockResolvedValue({});
    mockGetUserByID.mockResolvedValue({
      user: { userId: "user-1", preferredLoginName: "test@example.com" },
    });
    mockCookies.mockResolvedValue({
      set: vi.fn(),
    });
  });

  test("should handle failing getSession when no auth methods exist (stale cookie scenario)", async () => {
    // 1. Cookie exists
    mockGetSessionCookieByLoginName.mockResolvedValue({
      id: "stale-session-id",
      token: "stale-token",
    });

    // 2. getSession fails (throws or returns null/invalid)
    // Simulating call returning nothing useful or throwing
    mockGetSession.mockRejectedValue(new Error("Session not found"));
    // OR: mockGetSession.mockResolvedValue({}); // depending on how generic client behaves

    // 3. No auth methods (user needs setup)
    mockListAuthenticationMethodTypes.mockResolvedValue({
      authMethodTypes: [],
    });

    // 4. Mock session creation success
    mockCreateSessionAndUpdateCookie.mockResolvedValue({
      session: {
        id: "new-session-id",
        factors: { user: { id: "user-1", loginName: "test@example.com", organizationId: "org-1" } },
      },
    });

    const result = await sendVerification({
      userId: "user-1",
      code: "123456",
      isInvite: false,
    });

    // Expect redirect to authenticator setup
    expect(result).toEqual({
      redirect: "/authenticator/set?sessionId=new-session-id&loginName=test%40example.com",
    });

    // Verify getSession was called (and failed, but we recovered)
    expect(mockGetSession).toHaveBeenCalled();
    // Verify creation was attempted
    expect(mockCreateSessionAndUpdateCookie).toHaveBeenCalled();
    // The signed verification check is issued for the verified user
    const { setUserVerificationCheckCookie } = await import("@/lib/server/verification-check");
    expect(setUserVerificationCheckCookie).toHaveBeenCalledWith("user-1");
  });

  test("should include requestId in /authenticator/set redirect when provided", async () => {
    // 1. No existing session cookie
    mockGetSessionCookieByLoginName.mockResolvedValue(undefined);

    // 2. No auth methods (user needs setup)
    mockListAuthenticationMethodTypes.mockResolvedValue({
      authMethodTypes: [],
    });

    // 3. Mock session creation success
    mockCreateSessionAndUpdateCookie.mockResolvedValue({
      session: {
        id: "new-session-id",
        factors: { user: { id: "user-1", loginName: "test@example.com", organizationId: "org-1" } },
      },
    });

    const result = await sendVerification({
      userId: "user-1",
      code: "123456",
      isInvite: false,
      requestId: "oidc_auth-req-123",
    });

    // Expect redirect to include requestId
    expect(result).toEqual({
      redirect: expect.stringContaining("/authenticator/set?"),
    });
    const redirectUrl = (result as { redirect: string }).redirect;
    const params = new URLSearchParams(redirectUrl.split("?")[1]);
    expect(params.get("requestId")).toBe("oidc_auth-req-123");
    expect(params.get("sessionId")).toBe("new-session-id");
    expect(params.get("loginName")).toBe("test@example.com");
  });

  test("should NOT include requestId in /authenticator/set redirect when not provided", async () => {
    // 1. No existing session cookie
    mockGetSessionCookieByLoginName.mockResolvedValue(undefined);

    // 2. No auth methods (user needs setup)
    mockListAuthenticationMethodTypes.mockResolvedValue({
      authMethodTypes: [],
    });

    // 3. Mock session creation success
    mockCreateSessionAndUpdateCookie.mockResolvedValue({
      session: {
        id: "new-session-id",
        factors: { user: { id: "user-1", loginName: "test@example.com", organizationId: "org-1" } },
      },
    });

    const result = await sendVerification({
      userId: "user-1",
      code: "123456",
      isInvite: false,
      // no requestId
    });

    const redirectUrl = (result as { redirect: string }).redirect;
    const params = new URLSearchParams(redirectUrl.split("?")[1]);
    expect(params.get("requestId")).toBeNull();
  });

  test("should fall back to user.preferredLoginName for session cookie lookup when loginName is undefined", async () => {
    // Simulate the email-link scenario: loginName is undefined but userId is provided
    mockGetSessionCookieByLoginName.mockResolvedValue(undefined);
    mockGetUserByID.mockResolvedValue({
      user: { userId: "user-1", preferredLoginName: "test@example.com" },
    });
    mockListAuthenticationMethodTypes.mockResolvedValue({
      authMethodTypes: [],
    });
    mockCreateSessionAndUpdateCookie.mockResolvedValue({
      session: {
        id: "new-session-id",
        factors: { user: { id: "user-1", loginName: "test@example.com", organizationId: "org-1" } },
      },
    });

    await sendVerification({
      userId: "user-1",
      code: "123456",
      isInvite: false,
      loginName: undefined, // explicitly undefined, like from email link
    });

    // The key assertion: session cookie lookup should use preferredLoginName as fallback
    expect(mockGetSessionCookieByLoginName).toHaveBeenCalledWith({
      loginName: "test@example.com",
      organization: undefined,
    });
  });
});

describe("trySendVerification", () => {
  let mockSendEmailCode: any;
  let mockCreateInviteCode: any;
  let originalBasePath: string | undefined;

  beforeEach(() => {
    originalBasePath = process.env.NEXT_PUBLIC_BASE_PATH;
    process.env.NEXT_PUBLIC_BASE_PATH = "/ui/v2/login";

    vi.clearAllMocks();
    mockSendEmailCode = zitadelSendEmailCode;
    mockCreateInviteCode = createInviteCode;
    mockSendEmailCode.mockResolvedValue({});
    mockCreateInviteCode.mockResolvedValue({});
  });

  afterEach(() => {
    if (originalBasePath === undefined) {
      delete process.env.NEXT_PUBLIC_BASE_PATH;
    } else {
      process.env.NEXT_PUBLIC_BASE_PATH = originalBasePath;
    }
  });

  test("should call sendEmailCode with correct URL template for non-invite and return true", async () => {
    const result = await trySendVerification({
      userId: "user-1",
      isInvite: false,
    });

    expect(result).toBe(true);
    expect(mockSendEmailCode).toHaveBeenCalledWith({
      serviceConfig: {},
      userId: "user-1",
      urlTemplate: "https://example.com/ui/v2/login/verify?code={{.Code}}&userId={{.UserID}}&organization={{.OrgID}}",
    });
    expect(mockCreateInviteCode).not.toHaveBeenCalled();
  });

  test("should call createInviteCode with correct URL template for invite and return true", async () => {
    const result = await trySendVerification({
      userId: "user-1",
      isInvite: true,
    });

    expect(result).toBe(true);
    expect(mockCreateInviteCode).toHaveBeenCalledWith({
      serviceConfig: {},
      userId: "user-1",
      urlTemplate:
        "https://example.com/ui/v2/login/verify?code={{.Code}}&userId={{.UserID}}&organization={{.OrgID}}&invite=true",
    });
    expect(mockSendEmailCode).not.toHaveBeenCalled();
  });

  test("should include URL-encoded requestId in URL template", async () => {
    const result = await trySendVerification({
      userId: "user-1",
      isInvite: false,
      requestId: "req-123",
    });

    expect(result).toBe(true);
    expect(mockSendEmailCode).toHaveBeenCalledWith({
      serviceConfig: {},
      userId: "user-1",
      urlTemplate:
        "https://example.com/ui/v2/login/verify?code={{.Code}}&userId={{.UserID}}&organization={{.OrgID}}&requestId=req-123&mailId=MAIL-ID-12ch",
    });
  });

  test("should URL-encode special characters in requestId", async () => {
    const result = await trySendVerification({
      userId: "user-1",
      isInvite: false,
      requestId: "req&id=injected",
    });

    expect(result).toBe(true);
    expect(mockSendEmailCode).toHaveBeenCalledWith({
      serviceConfig: {},
      userId: "user-1",
      urlTemplate:
        "https://example.com/ui/v2/login/verify?code={{.Code}}&userId={{.UserID}}&organization={{.OrgID}}&requestId=req%26id%3Dinjected&mailId=MAIL-ID-12ch",
    });
  });

  test("should include invite=true and requestId for invite with requestId", async () => {
    const result = await trySendVerification({
      userId: "user-1",
      isInvite: true,
      requestId: "req-456",
    });

    expect(result).toBe(true);
    expect(mockCreateInviteCode).toHaveBeenCalledWith({
      serviceConfig: {},
      userId: "user-1",
      urlTemplate:
        "https://example.com/ui/v2/login/verify?code={{.Code}}&userId={{.UserID}}&organization={{.OrgID}}&invite=true&requestId=req-456&mailId=MAIL-ID-12ch",
    });
  });

  test("should return false when sendEmailCode fails", async () => {
    mockSendEmailCode.mockRejectedValue(new Error("Network error"));

    const result = await trySendVerification({
      userId: "user-1",
      isInvite: false,
    });

    expect(result).toBe(false);
  });

  test("should return false when createInviteCode fails", async () => {
    mockCreateInviteCode.mockRejectedValue(new Error("Already invited"));

    const result = await trySendVerification({
      userId: "user-1",
      isInvite: true,
    });

    expect(result).toBe(false);
  });
});

describe("resendVerification", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("answers the same whether the code was sent or not", async () => {
    vi.mocked(createInviteCode).mockResolvedValue({} as any);
    const sent = await resendVerification({ userId: "user-1", isInvite: true });

    vi.mocked(createInviteCode).mockRejectedValue(Object.assign(new Error("already verified"), { code: 9 }));
    const alreadyVerified = await resendVerification({ userId: "user-1", isInvite: true });

    vi.mocked(zitadelSendEmailCode).mockRejectedValue(new Error("user not found"));
    const unknown = await resendVerification({ userId: "unknown", isInvite: false });

    expect(sent).toEqual({});
    expect(alreadyVerified).toEqual({});
    expect(unknown).toEqual({});
  });
});

describe("verifyTOTP", () => {
  let mockLoadMostRecentSession: any;
  let mockVerifyTOTPRegistration: any;
  let mockGetEnrollmentAuthorizationError: any;

  const totpSession = {
    id: "session-1",
    factors: { user: { id: "victim-1", loginName: "victim@example.com" } },
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    const _headers = await import("next/headers");
    vi.mocked(_headers.headers).mockResolvedValue(new Headers() as any);

    mockLoadMostRecentSession = vi.mocked((await import("@/lib/server/session")).loadMostRecentSession);
    mockVerifyTOTPRegistration = vi.mocked((await import("@/lib/server/zitadel")).verifyTOTPRegistration);
    mockGetEnrollmentAuthorizationError = vi.mocked(
      (await import("@/lib/server/enrollment-guard")).getSetupAuthorizationError,
    );

    mockLoadMostRecentSession.mockResolvedValue(totpSession);
  });

  test("rejects TOTP enrollment on an unauthenticated (identify-only) session", async () => {
    mockGetEnrollmentAuthorizationError.mockResolvedValue(
      "You have to authenticate or have a valid User Verification Check",
    );

    const result = await verifyTOTP("123456", "victim@example.com", "org-1");

    expect(result).toEqual({ error: "You have to authenticate or have a valid User Verification Check" });
    expect(mockGetEnrollmentAuthorizationError).toHaveBeenCalledWith({
      serviceConfig: {},
      session: totpSession,
      userId: "victim-1",
      method: "totp",
    });
    expect(mockVerifyTOTPRegistration).not.toHaveBeenCalled();
  });

  test("verifies TOTP registration when the session is authorized", async () => {
    mockGetEnrollmentAuthorizationError.mockResolvedValue(null);
    mockVerifyTOTPRegistration.mockResolvedValue({ done: true });

    const result = await verifyTOTP("123456", "victim@example.com", "org-1");

    expect(mockVerifyTOTPRegistration).toHaveBeenCalledWith({
      serviceConfig: {},
      code: "123456",
      userId: "victim-1",
    });
    expect(result).toEqual({ done: true });
  });

  test("throws when the session has no user id", async () => {
    mockLoadMostRecentSession.mockResolvedValue({ id: "session-1", factors: {} });

    await expect(verifyTOTP("123456")).rejects.toThrow("No user id found in session.");
    expect(mockVerifyTOTPRegistration).not.toHaveBeenCalled();
  });
});

describe("resendVerification", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("NEXT_PUBLIC_BASE_PATH", "/ui/v2/login");
    vi.mocked(zitadelSendEmailCode).mockResolvedValue({} as any);
    vi.mocked(createInviteCode).mockResolvedValue({} as any);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  test("adds the request to the verification link", async () => {
    await resendVerification({ userId: "user-1", isInvite: false, requestId: "req-123" });

    expect(zitadelSendEmailCode).toHaveBeenCalledWith({
      serviceConfig: {},
      userId: "user-1",
      urlTemplate:
        "https://example.com/ui/v2/login/verify?code={{.Code}}&userId={{.UserID}}&organization={{.OrgID}}&requestId=req-123&mailId=MAIL-ID-12ch",
    });
  });

  test("adds the request to the invite link", async () => {
    await resendVerification({ userId: "user-1", isInvite: true, requestId: "req-123" });

    expect(createInviteCode).toHaveBeenCalledWith({
      serviceConfig: {},
      userId: "user-1",
      urlTemplate:
        "https://example.com/ui/v2/login/verify?code={{.Code}}&userId={{.UserID}}&organization={{.OrgID}}&invite=true&requestId=req-123&mailId=MAIL-ID-12ch",
    });
  });

  test.each([false, true])(
    "keeps the link within the 200 characters the API accepts for a link template (invite: %s)",
    async (isInvite) => {
      vi.mocked(getPublicHostWithProtocol).mockReturnValueOnce("https://login.customer-company.example.com");

      await resendVerification({ userId: "user-1", isInvite, requestId: "oidc_V2_329474821345098765" });

      const sender = isInvite ? createInviteCode : zitadelSendEmailCode;
      const { urlTemplate } = vi.mocked(sender).mock.calls[0][0];
      expect(urlTemplate).toContain("https://login.customer-company.example.com/ui/v2/login/verify?");
      expect(urlTemplate).toContain("&requestId=oidc_V2_329474821345098765&mailId=MAIL-ID-12ch");
      expect(urlTemplate.length).toBeLessThanOrEqual(200);
    },
  );

  test("sends a link without a request as before", async () => {
    await resendVerification({ userId: "user-1", isInvite: false });

    expect(zitadelSendEmailCode).toHaveBeenCalledWith({
      serviceConfig: {},
      userId: "user-1",
      urlTemplate: "https://example.com/ui/v2/login/verify?code={{.Code}}&userId={{.UserID}}&organization={{.OrgID}}",
    });
  });
});

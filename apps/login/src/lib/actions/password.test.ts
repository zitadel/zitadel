import { changePassword, checkSessionAndSetPassword, resetPassword, sendPassword } from "@/lib/actions/password";
import { ClassifiedConnectError } from "@/lib/server/grpc/interceptors/error-classification";
import { Code, ConnectError } from "@connectrpc/connect";
import { AuthenticationMethodType } from "@zitadel/proto/zitadel/user/v2/user_service_pb";
import { beforeEach, describe, expect, test, vi } from "vitest";

// Mock dependencies
vi.mock("next/headers", () => ({
  headers: vi.fn(),
}));

vi.mock("@zitadel/client", () => ({
  create: vi.fn(),
  Code: { InvalidArgument: 3, FailedPrecondition: 9 },
  ConnectError: class extends Error {
    code: number;
    constructor(msg: string, code: number) {
      super(msg);
      this.code = code;
    }
  },
  timestampDate: (ts: any) => new Date(Number(ts.seconds) * 1000),
}));

vi.mock("@/lib/server/service-url", () => ({
  getServiceConfig: vi.fn(),
}));

vi.mock("@/lib/server/zitadel", () => ({
  getLoginSettings: vi.fn(),
  listAuthenticationMethodTypes: vi.fn(),
  getSession: vi.fn(),
  setPassword: vi.fn(),
  createServerTransport: vi.fn(),
  getLockoutSettings: vi.fn(),
  passwordReset: vi.fn(),
  getUserByID: vi.fn(),
  setUserPassword: vi.fn(),
  getPasswordExpirySettings: vi.fn(),
  searchUsers: vi.fn(),
}));

vi.mock("@/lib/server/session-cookie", () => ({
  createSessionAndUpdateCookie: vi.fn(),
  setSessionAndUpdateCookie: vi.fn(),
}));

vi.mock("@/lib/server/cookies", () => ({
  getSessionCookieById: vi.fn(),
  getSessionCookieByLoginName: vi.fn(),
}));

vi.mock("@/lib/server/mail-request-proof", () => ({
  mailLinkRequestParams: vi.fn(async (requestId?: string) =>
    requestId ? `&requestId=${encodeURIComponent(requestId)}&mailId=MAIL-ID-12ch` : "",
  ),
}));

vi.mock("next-intl/server", () => ({
  getTranslations: vi.fn(() => (key: string) => key),
}));

vi.mock("@/lib/server/verify-helper", () => ({
  checkEmailVerification: vi.fn(),
  checkMFAFactors: vi.fn(),
  checkPasswordChangeRequired: vi.fn(),
  checkUserVerification: vi.fn(),
}));

vi.mock("@/lib/actions/flow", () => ({
  completeFlowOrGetUrl: vi.fn(),
}));

// keep the policy lookup, skip the padding of the response time
vi.mock("@/lib/server/enumeration-protection", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/server/enumeration-protection")>()),
  waitUntilElapsed: vi.fn(),
}));

describe("checkSessionAndSetPassword", () => {
  let mockHeaders: any;
  let mockGetServiceConfig: any;
  let mockGetSessionCookieById: any;
  let mockGetSession: any;
  let mockListAuthenticationMethodTypes: any;
  let mockGetLoginSettings: any;
  let mockGetLockoutSettings: any;
  let mockSetPassword: any;
  let mockSetSessionAndUpdateCookie: any;

  beforeEach(async () => {
    vi.clearAllMocks();

    const { headers } = await import("next/headers");
    const { getServiceConfig } = await import("@/lib/server/service-url");
    const { getSessionCookieById } = await import("@/lib/server/cookies");
    const { getSession, listAuthenticationMethodTypes, getLoginSettings, getLockoutSettings, setPassword } =
      await import("@/lib/server/zitadel");
    const { setSessionAndUpdateCookie } = await import("@/lib/server/session-cookie");

    mockHeaders = vi.mocked(headers);
    mockGetServiceConfig = vi.mocked(getServiceConfig);
    mockGetSessionCookieById = vi.mocked(getSessionCookieById);
    mockGetSession = vi.mocked(getSession);
    mockListAuthenticationMethodTypes = vi.mocked(listAuthenticationMethodTypes);
    mockGetLoginSettings = vi.mocked(getLoginSettings);
    mockGetLockoutSettings = vi.mocked(getLockoutSettings);
    mockSetPassword = vi.mocked(setPassword);
    mockSetSessionAndUpdateCookie = vi.mocked(setSessionAndUpdateCookie);

    mockHeaders.mockResolvedValue({});
    mockGetServiceConfig.mockReturnValue({ serviceConfig: { baseUrl: "https://api.example.com" } });

    // Default session setup
    mockGetSessionCookieById.mockResolvedValue({ id: "session123", token: "token123", organization: "org123" });
    mockGetSession.mockResolvedValue({
      session: {
        factors: {
          user: { id: "user123", organizationId: "org123" },
          password: { verifiedAt: { seconds: Math.floor(Date.now() / 1000) } },
        },
      },
    });

    // Default: Only password method
    mockListAuthenticationMethodTypes.mockResolvedValue({
      authMethodTypes: [AuthenticationMethodType.PASSWORD],
    });

    // Default: login settings with password and second factor check lifetimes
    mockGetLoginSettings.mockResolvedValue({
      forceMfa: false,
      allowLocalAuthentication: true,
      passwordCheckLifetime: { seconds: BigInt(60 * 60 * 24), nanos: 0 },
      secondFactorCheckLifetime: { seconds: BigInt(60 * 60 * 18), nanos: 0 },
      multiFactorCheckLifetime: { seconds: BigInt(60 * 60 * 12), nanos: 0 },
    });

    // Default: current password verification succeeds
    mockSetSessionAndUpdateCookie.mockResolvedValue({});

    mockSetPassword.mockResolvedValue({});

    // Default: the user must change the password, which is when the login offers the change
    const { getUserByID, getPasswordExpirySettings } = await import("@/lib/server/zitadel");
    vi.mocked(getUserByID).mockResolvedValue({
      user: { userId: "user123", state: 1, type: { case: "human", value: { passwordChangeRequired: true } } },
    } as any);
    vi.mocked(getPasswordExpirySettings).mockResolvedValue({} as any);
  });

  test("should verify current password and set new password", async () => {
    await checkSessionAndSetPassword({
      sessionId: "session123",
      currentPassword: "oldpassword",
      password: "newpassword",
    });

    expect(mockSetSessionAndUpdateCookie).toHaveBeenCalledWith(
      expect.objectContaining({
        recentCookie: expect.objectContaining({ id: "session123" }),
      }),
    );
    expect(mockSetPassword).toHaveBeenCalled();
  });

  test("should return error when current password is incorrect", async () => {
    mockSetSessionAndUpdateCookie.mockRejectedValue(new Error("invalid password"));

    const result = await checkSessionAndSetPassword({
      sessionId: "session123",
      currentPassword: "wrongpassword",
      password: "newpassword",
    });

    expect(result).toEqual({ error: "change.errors.currentPasswordInvalid" });
    expect(mockSetPassword).not.toHaveBeenCalled();
  });

  test("should return generic error when current password is incorrect and ignoreUnknownUsernames is true", async () => {
    mockGetLoginSettings.mockResolvedValue({
      forceMfa: false,
      allowLocalAuthentication: true,
      passwordCheckLifetime: { seconds: BigInt(60 * 60 * 24), nanos: 0 },
      ignoreUnknownUsernames: true,
    });
    mockSetSessionAndUpdateCookie.mockRejectedValue(new Error("invalid password"));

    const result = await checkSessionAndSetPassword({
      sessionId: "session123",
      currentPassword: "wrongpassword",
      password: "newpassword",
    });

    expect(result).toEqual({ error: "change.errors.couldNotVerifyPassword" });
    expect(mockSetPassword).not.toHaveBeenCalled();
  });

  test("should refuse when the user's org does not allow local authentication", async () => {
    mockGetLoginSettings.mockResolvedValue({
      passwordCheckLifetime: { seconds: BigInt(60 * 60 * 24), nanos: 0 },
      allowLocalAuthentication: false,
    });

    const result = await checkSessionAndSetPassword({
      sessionId: "session123",
      currentPassword: "oldpassword",
      password: "newpassword",
    });

    expect(result).toEqual({ error: "errors.localAuthenticationNotAllowed" });
    expect(mockGetLoginSettings).toHaveBeenCalledWith(expect.objectContaining({ organization: "org123" }));
    expect(mockSetSessionAndUpdateCookie).not.toHaveBeenCalled();
    expect(mockSetPassword).not.toHaveBeenCalled();
  });

  test("should pass requestId from session cookie to setSessionAndUpdateCookie", async () => {
    mockGetSessionCookieById.mockResolvedValue({
      id: "session123",
      token: "token123",
      organization: "org123",
      requestId: "oidc-request-456",
    });

    await checkSessionAndSetPassword({
      sessionId: "session123",
      currentPassword: "oldpassword",
      password: "newpassword",
    });

    expect(mockSetSessionAndUpdateCookie).toHaveBeenCalledWith(
      expect.objectContaining({
        requestId: "oidc-request-456",
      }),
    );
  });

  test("should return lockout error with attempt counts when failedAttempts error is thrown", async () => {
    mockSetSessionAndUpdateCookie.mockRejectedValue({ failedAttempts: 3 });
    mockGetLockoutSettings.mockResolvedValue({ maxPasswordAttempts: BigInt(5) });

    const result = await checkSessionAndSetPassword({
      sessionId: "session123",
      currentPassword: "wrongpassword",
      password: "newpassword",
    });

    expect(result).toEqual({ error: "errors.failedToAuthenticate" });
    expect(mockGetLockoutSettings).toHaveBeenCalled();
    expect(mockSetPassword).not.toHaveBeenCalled();
  });

  test("should return generic error for failedAttempts when ignoreUnknownUsernames is true", async () => {
    mockGetLoginSettings.mockResolvedValue({
      forceMfa: false,
      allowLocalAuthentication: true,
      passwordCheckLifetime: { seconds: BigInt(60 * 60 * 24), nanos: 0 },
      ignoreUnknownUsernames: true,
    });
    mockSetSessionAndUpdateCookie.mockRejectedValue({ failedAttempts: 3 });

    const result = await checkSessionAndSetPassword({
      sessionId: "session123",
      currentPassword: "wrongpassword",
      password: "newpassword",
    });

    expect(result).toEqual({ error: "errors.failedToAuthenticateNoLimit" });
    expect(mockGetLockoutSettings).not.toHaveBeenCalled();
    expect(mockSetPassword).not.toHaveBeenCalled();
  });

  test("should return error when session cookie not found", async () => {
    mockGetSessionCookieById.mockResolvedValue(null);

    const result = await checkSessionAndSetPassword({
      sessionId: "session123",
      currentPassword: "oldpassword",
      password: "newpassword",
    });

    expect(result).toEqual({ error: "Could not load session cookie" });
    expect(mockSetSessionAndUpdateCookie).not.toHaveBeenCalled();
    expect(mockSetPassword).not.toHaveBeenCalled();
  });

  test("should return error when session has no user", async () => {
    mockGetSession.mockResolvedValue({
      session: { factors: {} },
    });

    const result = await checkSessionAndSetPassword({
      sessionId: "session123",
      currentPassword: "oldpassword",
      password: "newpassword",
    });

    expect(result).toEqual({ error: "errors.couldNotLoadSession" });
    expect(mockSetPassword).not.toHaveBeenCalled();
  });

  test("should use default lifetime when login settings have no passwordCheckLifetime", async () => {
    mockGetLoginSettings.mockResolvedValue({ forceMfa: false, allowLocalAuthentication: true });

    await checkSessionAndSetPassword({
      sessionId: "session123",
      currentPassword: "oldpassword",
      password: "newpassword",
    });

    expect(mockSetSessionAndUpdateCookie).toHaveBeenCalledWith(
      expect.objectContaining({
        lifetime: expect.objectContaining({ seconds: BigInt(60 * 60 * 24) }),
      }),
    );
    expect(mockSetPassword).toHaveBeenCalled();
  });

  test("should handle setPassword failure with failed precondition", async () => {
    // Use real ConnectError + ClassifiedConnectError to match runtime behavior
    // where the error-classification interceptor wraps transport errors.
    const classifiedError = new ClassifiedConnectError(
      new ConnectError("User is not yet initialized", Code.FailedPrecondition),
    );
    mockSetPassword.mockRejectedValue(classifiedError);

    const result = await checkSessionAndSetPassword({
      sessionId: "session123",
      currentPassword: "oldpassword",
      password: "newpassword",
    });

    expect(result).toEqual({ error: "errors.failedPrecondition" });
  });

  // An attacker who knows the current password must not be able to change it while the
  // second factor still stands in the way of the login: that locks the owner out.
  describe("does not change the password with the current password alone", () => {
    const now = () => ({ seconds: BigInt(Math.floor(Date.now() / 1000)), nanos: 0 });

    const userWhoMustChangePassword = (passwordChangeRequired: boolean) => ({
      user: {
        userId: "user123",
        state: 1,
        type: { case: "human", value: { passwordChangeRequired } },
      },
    });

    beforeEach(async () => {
      const { getUserByID, getPasswordExpirySettings } = await import("@/lib/server/zitadel");
      vi.mocked(getUserByID).mockResolvedValue(userWhoMustChangePassword(true) as any);
      vi.mocked(getPasswordExpirySettings).mockResolvedValue({} as any);
    });

    test("for a user with a second factor the session has not passed", async () => {
      mockListAuthenticationMethodTypes.mockResolvedValue({
        authMethodTypes: [AuthenticationMethodType.PASSWORD, AuthenticationMethodType.OTP_SMS],
      });
      // the session only holds the user and the password check: no SMS code was entered
      mockGetSession.mockResolvedValue({
        session: {
          factors: {
            user: { id: "user123", organizationId: "org123" },
            password: { verifiedAt: now() },
          },
        },
      });

      const result = await checkSessionAndSetPassword({
        sessionId: "session123",
        currentPassword: "known-to-attacker",
        password: "attacker-chosen",
      });

      expect(mockSetPassword).not.toHaveBeenCalled();
      expect(result).toHaveProperty("error");
    });

    test("when the login policy forces a second factor the session has not passed", async () => {
      mockGetLoginSettings.mockResolvedValue({
        forceMfa: true,
        allowLocalAuthentication: true,
        passwordCheckLifetime: { seconds: BigInt(60 * 60 * 24), nanos: 0 },
      });

      const result = await checkSessionAndSetPassword({
        sessionId: "session123",
        currentPassword: "known-to-attacker",
        password: "attacker-chosen",
      });

      expect(mockSetPassword).not.toHaveBeenCalled();
      expect(result).toHaveProperty("error");
    });

    test("for a user who does not have to change the password", async () => {
      // the change page is only meant for a required or expired password
      const { getUserByID } = await import("@/lib/server/zitadel");
      vi.mocked(getUserByID).mockResolvedValue(userWhoMustChangePassword(false) as any);

      const result = await checkSessionAndSetPassword({
        sessionId: "session123",
        currentPassword: "known-to-attacker",
        password: "attacker-chosen",
      });

      expect(mockSetPassword).not.toHaveBeenCalled();
      expect(result).toHaveProperty("error");
    });

    test("when the second factor was passed before its check lifetime", async () => {
      // for example a session left open on an unattended device
      mockListAuthenticationMethodTypes.mockResolvedValue({
        authMethodTypes: [AuthenticationMethodType.PASSWORD, AuthenticationMethodType.OTP_SMS],
      });
      mockGetSession.mockResolvedValue({
        session: {
          factors: {
            user: { id: "user123", organizationId: "org123" },
            password: { verifiedAt: now() },
            otpSms: { verifiedAt: { seconds: BigInt(Math.floor(Date.now() / 1000) - 60 * 60 * 19), nanos: 0 } },
          },
        },
      });

      const result = await checkSessionAndSetPassword({
        sessionId: "session123",
        currentPassword: "oldpassword",
        password: "newpassword",
      });

      expect(mockSetPassword).not.toHaveBeenCalled();
      expect(result).toHaveProperty("error");
    });

    test("when the checks cannot be loaded", async () => {
      const { getUserByID } = await import("@/lib/server/zitadel");
      vi.mocked(getUserByID).mockRejectedValue(new Error("unavailable"));

      const result = await checkSessionAndSetPassword({
        sessionId: "session123",
        currentPassword: "oldpassword",
        password: "newpassword",
      });

      expect(mockSetPassword).not.toHaveBeenCalled();
      expect(result).toHaveProperty("error");
    });

    test("but does change it once the session passed the second factor", async () => {
      mockListAuthenticationMethodTypes.mockResolvedValue({
        authMethodTypes: [AuthenticationMethodType.PASSWORD, AuthenticationMethodType.OTP_SMS],
      });
      mockGetSession.mockResolvedValue({
        session: {
          factors: {
            user: { id: "user123", organizationId: "org123" },
            password: { verifiedAt: now() },
            otpSms: { verifiedAt: now() },
          },
        },
      });

      await checkSessionAndSetPassword({
        sessionId: "session123",
        currentPassword: "oldpassword",
        password: "newpassword",
      });

      expect(mockSetPassword).toHaveBeenCalled();
    });

    test("and completes the flow on the same session after the change", async () => {
      // the session keeps its second factor: the user is not asked for it again
      mockListAuthenticationMethodTypes.mockResolvedValue({
        authMethodTypes: [AuthenticationMethodType.PASSWORD, AuthenticationMethodType.TOTP],
      });
      mockGetSession.mockResolvedValue({
        session: {
          factors: {
            user: { id: "user123", organizationId: "org123", loginName: "user@example.com" },
            password: { verifiedAt: now() },
            totp: { verifiedAt: now() },
          },
        },
      });
      mockSetSessionAndUpdateCookie.mockResolvedValue({
        id: "session123",
        factors: { user: { id: "user123", organizationId: "org123", loginName: "user@example.com" } },
      });
      const { completeFlowOrGetUrl } = await import("@/lib/actions/flow");
      vi.mocked(completeFlowOrGetUrl).mockResolvedValue({ redirect: "https://app.example.com/callback" });

      const result = await checkSessionAndSetPassword({
        sessionId: "session123",
        currentPassword: "oldpassword",
        password: "newpassword",
        requestId: "oidc_123",
      });

      expect(mockSetPassword).toHaveBeenCalled();
      // the new password is checked on the same session after the change
      expect(mockSetSessionAndUpdateCookie).toHaveBeenLastCalledWith(expect.objectContaining({ requestId: "oidc_123" }));
      expect(completeFlowOrGetUrl).toHaveBeenCalledWith(
        { sessionId: "session123", requestId: "oidc_123", organization: "org123" },
        undefined,
      );
      expect(result).toEqual({ redirect: "https://app.example.com/callback" });
    });
  });
});

describe("sendPassword", () => {
  let mockHeaders: any;
  let mockGetServiceConfig: any;
  let mockGetSessionCookieByLoginName: any;
  let mockSearchUsers: any;
  let mockGetLoginSettings: any;
  let mockCreateSessionAndUpdateCookie: any;
  let mockSetSessionAndUpdateCookie: any;
  let mockGetLockoutSettings: any;
  let mockGetSession: any;

  beforeEach(async () => {
    vi.clearAllMocks();

    const { headers } = await import("next/headers");
    const { getServiceConfig } = await import("@/lib/server/service-url");
    const { getSessionCookieByLoginName } = await import("@/lib/server/cookies");
    const { getLoginSettings, getLockoutSettings, getSession, searchUsers } = await import("@/lib/server/zitadel");
    const { createSessionAndUpdateCookie, setSessionAndUpdateCookie } = await import("@/lib/server/session-cookie");

    mockHeaders = vi.mocked(headers);
    mockGetServiceConfig = vi.mocked(getServiceConfig);
    mockGetSessionCookieByLoginName = vi.mocked(getSessionCookieByLoginName);
    mockSearchUsers = vi.mocked(searchUsers);
    mockGetLoginSettings = vi.mocked(getLoginSettings);
    mockCreateSessionAndUpdateCookie = vi.mocked(createSessionAndUpdateCookie);
    mockSetSessionAndUpdateCookie = vi.mocked(setSessionAndUpdateCookie);
    mockCreateSessionAndUpdateCookie = vi.mocked(createSessionAndUpdateCookie);
    mockSetSessionAndUpdateCookie = vi.mocked(setSessionAndUpdateCookie);
    mockGetLockoutSettings = vi.mocked(getLockoutSettings);
    mockGetSession = vi.mocked(getSession);

    // Default: the session of the cookie still belongs to the login name of the tests
    mockGetSession.mockResolvedValue({
      session: { id: "session123", factors: { user: { id: "user123", loginName: "user@example.com" } } },
    });

    const { completeFlowOrGetUrl } = await import("@/lib/actions/flow");
    vi.mocked(completeFlowOrGetUrl).mockResolvedValue({ redirect: "https://example.com" });

    const verifyHelper = await import("@/lib/server/verify-helper");
    vi.mocked(verifyHelper.checkPasswordChangeRequired).mockReturnValue(undefined);
    vi.mocked(verifyHelper.checkEmailVerification).mockReturnValue(undefined);
    vi.mocked(verifyHelper.checkMFAFactors).mockResolvedValue(undefined);

    mockHeaders.mockResolvedValue({});
    mockGetServiceConfig.mockReturnValue({ serviceConfig: { baseUrl: "https://api.example.com" } });
  });

  test("should return generic error when user not found and ignoreUnknownUsernames is true", async () => {
    mockGetSessionCookieByLoginName.mockResolvedValue(null);
    mockSearchUsers.mockResolvedValue({ result: [] });
    mockGetLoginSettings.mockResolvedValue({ ignoreUnknownUsernames: true, allowLocalAuthentication: true });

    const result = await sendPassword({
      loginName: "unknown@example.com",
      checks: { password: { password: "password" } } as any,
    });

    expect(result).toEqual({ error: "errors.failedToAuthenticateNoLimit" });
  });

  test("should return specific error when user not found and ignoreUnknownUsernames is false", async () => {
    mockGetSessionCookieByLoginName.mockResolvedValue(null);
    mockSearchUsers.mockResolvedValue({ result: [] });
    mockGetLoginSettings.mockResolvedValue({ ignoreUnknownUsernames: false, allowLocalAuthentication: true });

    const result = await sendPassword({
      loginName: "unknown@example.com",
      checks: { password: { password: "password" } } as any,
    });

    expect(result).toEqual({ error: "errors.couldNotVerifyPassword" });
  });

  test("should return generic error when password verification fails and ignoreUnknownUsernames is true", async () => {
    mockGetSessionCookieByLoginName.mockResolvedValue(null);
    mockSearchUsers.mockResolvedValue({
      result: [{ userId: "user123", type: { case: "human", value: {} }, state: 1 }],
    });
    mockGetLoginSettings.mockResolvedValue({ ignoreUnknownUsernames: true, allowLocalAuthentication: true });
    mockCreateSessionAndUpdateCookie.mockRejectedValue({ failedAttempts: 1 });

    const result = await sendPassword({
      loginName: "user@example.com",
      checks: { password: { password: "wrong" } } as any,
    });

    expect(result).toEqual({ error: "errors.failedToAuthenticateNoLimit" });
  });

  test("should return generic error when session creation fails with unknown error and ignoreUnknownUsernames is true", async () => {
    mockGetSessionCookieByLoginName.mockResolvedValue(null);
    mockSearchUsers.mockResolvedValue({
      result: [{ userId: "user123", type: { case: "human", value: {} }, state: 1 }],
    });
    mockGetLoginSettings.mockResolvedValue({ ignoreUnknownUsernames: true, allowLocalAuthentication: true });
    // Simulate an error that is NOT a failed attempt error (e.g. database error)
    mockCreateSessionAndUpdateCookie.mockRejectedValue(new Error("Some internal error"));

    const result = await sendPassword({
      loginName: "user@example.com",
      checks: { password: { password: "correct" } } as any,
    });

    expect(result).toEqual({ error: "errors.failedToAuthenticateNoLimit" });
  });

  // Regression tests for: https://github.com/zitadel/zitadel/issues/12025
  // User discovery is case insensitive, so the post-discovery check that verifies *which*
  // identifier the user was found by must ignore case too. Otherwise "Jackson@Example.com"
  // resolves the user and is then rejected as unknown.
  test("should accept a differently cased login name when login with email and phone are disabled", async () => {
    mockGetSessionCookieByLoginName.mockResolvedValue(null);
    mockSearchUsers.mockResolvedValue({
      result: [
        {
          userId: "user123",
          preferredLoginName: "jackson@example.com",
          type: { case: "human", value: {} },
          state: 1,
        },
      ],
    });
    mockGetLoginSettings.mockResolvedValue({
      allowLocalAuthentication: true,
      disableLoginWithEmail: true,
      disableLoginWithPhone: true,
    });
    mockCreateSessionAndUpdateCookie.mockResolvedValue({
      session: { factors: { user: { id: "user123" } } },
      sessionCookie: { id: "session123" },
    });

    const result = await sendPassword({
      loginName: "Jackson@Example.com",
      checks: { password: { password: "password" } } as any,
    });

    expect(result).toEqual({ redirect: "https://example.com" });
    expect(mockCreateSessionAndUpdateCookie).toHaveBeenCalled();
  });

  test("should accept a differently cased email when login with email is disabled", async () => {
    mockGetSessionCookieByLoginName.mockResolvedValue(null);
    mockSearchUsers.mockResolvedValue({
      result: [
        {
          userId: "user123",
          preferredLoginName: "jackson",
          type: { case: "human", value: { phone: { phone: "+41791234567" } } },
          state: 1,
        },
      ],
    });
    mockGetLoginSettings.mockResolvedValue({
      allowLocalAuthentication: true,
      disableLoginWithPhone: true,
    });
    mockCreateSessionAndUpdateCookie.mockResolvedValue({
      session: { factors: { user: { id: "user123" } } },
      sessionCookie: { id: "session123" },
    });

    const result = await sendPassword({
      loginName: "Jackson",
      checks: { password: { password: "password" } } as any,
    });

    expect(result).toEqual({ redirect: "https://example.com" });
    expect(mockCreateSessionAndUpdateCookie).toHaveBeenCalled();
  });

  test("should still reject a login name that does not match the discovered user", async () => {
    mockGetSessionCookieByLoginName.mockResolvedValue(null);
    mockSearchUsers.mockResolvedValue({
      result: [
        {
          userId: "user123",
          preferredLoginName: "jackson@example.com",
          type: { case: "human", value: {} },
          state: 1,
        },
      ],
    });
    mockGetLoginSettings.mockResolvedValue({
      allowLocalAuthentication: true,
      disableLoginWithEmail: true,
      disableLoginWithPhone: true,
    });

    const result = await sendPassword({
      loginName: "someone-else@example.com",
      checks: { password: { password: "password" } } as any,
    });

    expect(result).toEqual({ error: "errors.couldNotVerifyPassword" });
    expect(mockCreateSessionAndUpdateCookie).not.toHaveBeenCalled();
  });

  test("should return specific error with lockout info when password verification fails and ignoreUnknownUsernames is false", async () => {
    mockGetSessionCookieByLoginName.mockResolvedValue(null);
    mockSearchUsers.mockResolvedValue({
      result: [{ userId: "user123", type: { case: "human", value: {} }, state: 1 }],
    });
    mockGetLoginSettings.mockResolvedValue({ ignoreUnknownUsernames: false, allowLocalAuthentication: true });
    mockCreateSessionAndUpdateCookie.mockRejectedValue({ failedAttempts: 1 });
    mockGetLockoutSettings.mockResolvedValue({ maxPasswordAttempts: BigInt(5) });

    const result = await sendPassword({
      loginName: "user@example.com",
      checks: { password: { password: "wrong" } } as any,
    });

    expect(result).toEqual({
      error: "errors.failedToAuthenticate",
    });
  });

  test("should forward only the password check when updating an existing session", async () => {
    const { create } = await import("@zitadel/client");
    vi.mocked(create).mockImplementation((_schema: any, value: any) => value);

    mockGetSessionCookieByLoginName.mockResolvedValue({
      id: "session123",
      token: "token123",
      organization: "org123",
    });
    mockGetLoginSettings.mockResolvedValue({
      allowLocalAuthentication: true,
      passwordCheckLifetime: { seconds: BigInt(864000), nanos: 0 },
    });
    mockSetSessionAndUpdateCookie.mockResolvedValue({
      factors: { user: { id: "user123", loginName: "user@example.com" } },
    });
    const { getUserByID } = await import("@/lib/server/zitadel");
    vi.mocked(getUserByID).mockResolvedValue({} as any);

    // a direct POST can send any checks next to the password
    await sendPassword({
      loginName: "user@example.com",
      checks: {
        password: { password: "password" },
        totp: { code: "123456" },
        user: { search: { case: "userId", value: "other-user" } },
      } as any,
    });

    expect(mockSetSessionAndUpdateCookie).toHaveBeenCalledWith(
      expect.objectContaining({
        checks: { password: { password: "password" } },
        lifetime: { seconds: BigInt(864000), nanos: 0 },
      }),
    );
  });

  test("should recreate session when session verification fails with keys/session terminated error and ignoreUnknownUsernames is true", async () => {
    mockGetSessionCookieByLoginName.mockResolvedValue({
      id: "session123",
      token: "token123",
      organization: "org123",
    });

    const terminatedError = { message: "session already terminated" };
    mockSetSessionAndUpdateCookie.mockRejectedValue(terminatedError);

    mockGetLoginSettings.mockResolvedValue({ ignoreUnknownUsernames: true, allowLocalAuthentication: true });

    mockSearchUsers.mockResolvedValue({
      result: [
        {
          userId: "user123",
          type: {
            case: "human",
            value: {
              email: { email: "user@example.com", isVerified: true },
              phone: { phone: "+1234567890", isVerified: true },
            },
          },
          state: 1, // Active
          preferredLoginName: "user@example.com",
        },
      ],
    });

    mockCreateSessionAndUpdateCookie.mockResolvedValue({
      session: { factors: { user: { id: "user123", loginName: "user@example.com" } } },
      sessionCookie: { id: "newSession", token: "newToken" },
    });

    // Execute
    await sendPassword({
      loginName: "user@example.com",
      checks: { password: { password: "password" } } as any,
    });

    expect(mockSetSessionAndUpdateCookie).toHaveBeenCalled();
    expect(mockCreateSessionAndUpdateCookie).toHaveBeenCalled();
  });

  // Regression tests for: https://github.com/zitadel/zitadel/issues/12615
  // Every password check counts towards the lockout policy. A password that was rejected on the
  // existing session must not be checked a second time on a new session.
  describe("with an existing session in the cookie", () => {
    const existingCookie = { id: "session123", token: "token123", loginName: "user@example.com", organization: "org123" };
    const activeUser = {
      userId: "user123",
      type: { case: "human", value: {} },
      state: 1,
      preferredLoginName: "user@example.com",
    };

    function classified(message: string, code: Code) {
      return new ClassifiedConnectError(new ConnectError(message, code));
    }

    // renders the translation parameters, so the tests can compare the whole message
    async function translateWithParams() {
      const { getTranslations } = await import("next-intl/server");
      vi.mocked(getTranslations).mockResolvedValueOnce(((key: string, params?: Record<string, unknown>) =>
        params ? `${key} ${JSON.stringify(params)}` : key) as any);
    }

    beforeEach(() => {
      mockGetSessionCookieByLoginName.mockResolvedValue(existingCookie);
      mockGetLoginSettings.mockResolvedValue({ ignoreUnknownUsernames: false, allowLocalAuthentication: true });
      mockGetLockoutSettings.mockResolvedValue({ maxPasswordAttempts: BigInt(5) });
      mockSearchUsers.mockResolvedValue({ result: [activeUser] });
    });

    test("should check a wrong password once and return the lockout info", async () => {
      await translateWithParams();
      mockSetSessionAndUpdateCookie.mockRejectedValue({ error: "Failed to authenticate", failedAttempts: 1 });

      const result = await sendPassword({
        loginName: "user@example.com",
        organization: "org123",
        checks: { password: { password: "wrong" } } as any,
      });

      expect(result).toEqual({
        error: `errors.failedToAuthenticate ${JSON.stringify({ failedAttempts: 1, maxPasswordAttempts: "5", lockoutMessage: "" })}`,
      });
      expect(mockSetSessionAndUpdateCookie).toHaveBeenCalledTimes(1);
      expect(mockCreateSessionAndUpdateCookie).not.toHaveBeenCalled();
      expect(mockSearchUsers).not.toHaveBeenCalled();
      expect(mockGetLockoutSettings).toHaveBeenCalledWith(expect.objectContaining({ orgId: "org123" }));
    });

    test("should return the same error as a wrong password on a new session", async () => {
      const wrongPassword = { error: "Failed to authenticate", failedAttempts: 2 };
      const command = { loginName: "user@example.com", checks: { password: { password: "wrong" } } as any };

      await translateWithParams();
      mockSetSessionAndUpdateCookie.mockRejectedValue(wrongPassword);
      const onExistingSession = await sendPassword(command);

      await translateWithParams();
      mockGetSessionCookieByLoginName.mockResolvedValue(null);
      mockCreateSessionAndUpdateCookie.mockRejectedValue(wrongPassword);
      const onNewSession = await sendPassword(command);

      expect(onExistingSession).toEqual(onNewSession);
      expect(mockSetSessionAndUpdateCookie).toHaveBeenCalledTimes(1);
      expect(mockCreateSessionAndUpdateCookie).toHaveBeenCalledTimes(1);
    });

    test("should not show a limit when the lockout policy has none", async () => {
      await translateWithParams();
      mockSetSessionAndUpdateCookie.mockRejectedValue({ failedAttempts: 3 });
      mockGetLockoutSettings.mockResolvedValue({ maxPasswordAttempts: BigInt(0) });

      const result = await sendPassword({
        loginName: "user@example.com",
        checks: { password: { password: "wrong" } } as any,
      });

      expect(result).toEqual({
        error: `errors.failedToAuthenticateNoLimit ${JSON.stringify({ failedAttempts: 3, maxPasswordAttempts: "?", lockoutMessage: "" })}`,
      });
      expect(mockCreateSessionAndUpdateCookie).not.toHaveBeenCalled();
    });

    test("should not check the password of a locked user a second time", async () => {
      await translateWithParams();
      // the API rejects a locked user with the number of failed attempts
      mockSetSessionAndUpdateCookie.mockRejectedValue({ error: "Failed to authenticate", failedAttempts: 5 });

      const result = await sendPassword({
        loginName: "user@example.com",
        checks: { password: { password: "any" } } as any,
      });

      expect(result).toEqual({
        error: `errors.failedToAuthenticate ${JSON.stringify({
          failedAttempts: 5,
          maxPasswordAttempts: "5",
          lockoutMessage: "errors.accountLockedContactAdmin",
        })}`,
      });
      expect(mockSetSessionAndUpdateCookie).toHaveBeenCalledTimes(1);
      expect(mockCreateSessionAndUpdateCookie).not.toHaveBeenCalled();
    });

    test("should not check the password again for a user that was locked without failed attempts", async () => {
      mockSetSessionAndUpdateCookie.mockRejectedValue({ error: "Failed to authenticate", failedAttempts: 0 });

      const result = await sendPassword({
        loginName: "user@example.com",
        checks: { password: { password: "any" } } as any,
      });

      // same message a new session returns for this rejection
      expect(result).toEqual({ error: "errors.couldNotCreateSessionForUser" });
      expect(mockCreateSessionAndUpdateCookie).not.toHaveBeenCalled();
    });

    test("should not check the password again when the API rejects it without attempt details", async () => {
      mockSetSessionAndUpdateCookie.mockRejectedValue(classified("Password is invalid", Code.InvalidArgument));

      const result = await sendPassword({
        loginName: "user@example.com",
        checks: { password: { password: "wrong" } } as any,
      });

      expect(result).toEqual({ error: "errors.couldNotCreateSessionForUser" });
      expect(mockCreateSessionAndUpdateCookie).not.toHaveBeenCalled();
    });

    test("should keep a wrong password indistinguishable when ignoreUnknownUsernames is true", async () => {
      mockGetLoginSettings.mockResolvedValue({ ignoreUnknownUsernames: true, allowLocalAuthentication: true });
      mockSetSessionAndUpdateCookie.mockRejectedValue({ failedAttempts: 1 });

      const result = await sendPassword({
        loginName: "user@example.com",
        checks: { password: { password: "wrong" } } as any,
      });

      expect(result).toEqual({ error: "errors.failedToAuthenticateNoLimit" });
      expect(mockGetLockoutSettings).not.toHaveBeenCalled();
      expect(mockCreateSessionAndUpdateCookie).not.toHaveBeenCalled();
    });

    test("should apply the enumeration protection of the request, not of the user's or the default organization", async () => {
      // an unknown user never has a session, so the settings of the user's organization must not change the message
      mockGetLoginSettings.mockImplementation(async ({ organization }: { organization?: string }) => ({
        ignoreUnknownUsernames: organization === undefined,
        allowLocalAuthentication: true,
      }));
      mockSetSessionAndUpdateCookie.mockRejectedValue({ failedAttempts: 1 });

      const result = await sendPassword({
        loginName: "user@example.com",
        defaultOrganization: "org-default",
        checks: { password: { password: "wrong" } } as any,
      });

      expect(result).toEqual({ error: "errors.failedToAuthenticateNoLimit" });
      expect(mockGetLockoutSettings).not.toHaveBeenCalled();
      expect(mockCreateSessionAndUpdateCookie).not.toHaveBeenCalled();
    });

    test("should not check the password again when the context settings cannot be loaded", async () => {
      mockGetLoginSettings.mockImplementation(async ({ organization }: { organization?: string }) =>
        organization === "org123" ? { ignoreUnknownUsernames: false, allowLocalAuthentication: true } : undefined,
      );
      mockSetSessionAndUpdateCookie.mockRejectedValue({ failedAttempts: 1 });

      const result = await sendPassword({
        loginName: "user@example.com",
        checks: { password: { password: "wrong" } } as any,
      });

      expect(result).toEqual({ error: "errors.couldNotVerifyPassword" });
      expect(mockCreateSessionAndUpdateCookie).not.toHaveBeenCalled();
    });

    test.each([
      ["was terminated", classified("Session is terminated (COMMAND-Hewfq)", Code.FailedPrecondition)],
      ["expired", classified("Session is expired (COMMAND-Hkl3d)", Code.FailedPrecondition)],
      ["does not exist anymore", classified("User ID missing (COMMAND-Sfw3f)", Code.FailedPrecondition)],
      ["is unknown to the API", classified("Session not found", Code.NotFound)],
      ["rejects the token of the cookie", classified("Permission denied (QUERY-dsfr3)", Code.PermissionDenied)],
      ["has no entry to update in the cookie", "updateSessionCookie<T>: session id not found"],
      ["could not be updated for an unknown reason", new Error("Some internal error")],
    ])("should sign in with a new session when the existing session %s", async (_name, sessionError) => {
      mockSetSessionAndUpdateCookie.mockRejectedValue(sessionError);
      mockCreateSessionAndUpdateCookie.mockResolvedValue({
        session: { id: "newSession", factors: { user: { id: "user123", loginName: "user@example.com" } } },
        sessionCookie: { id: "newSession", token: "newToken" },
      });
      const { getUserByID, listAuthenticationMethodTypes } = await import("@/lib/server/zitadel");
      vi.mocked(getUserByID).mockResolvedValue({ user: activeUser } as any);
      vi.mocked(listAuthenticationMethodTypes).mockResolvedValue({
        authMethodTypes: [AuthenticationMethodType.PASSWORD],
      } as any);

      const result = await sendPassword({
        loginName: "user@example.com",
        checks: { password: { password: "correct" } } as any,
      });

      expect(result).toEqual({ redirect: "https://example.com" });
      expect(mockSetSessionAndUpdateCookie).toHaveBeenCalledTimes(1);
      expect(mockCreateSessionAndUpdateCookie).toHaveBeenCalledTimes(1);
    });

    // The cookie finds the session by login name. Without the check, the password of the new owner
    // of a login name is checked against the account of the former owner, and rejected there.
    describe("that does not belong to the login name anymore", () => {
      const newOwner = { ...activeUser, userId: "user456" };

      beforeEach(async () => {
        const { create } = await import("@zitadel/client");
        vi.mocked(create).mockImplementation((_schema: any, value: any) => value);

        // the former owner of the login name was renamed, another user has the name now
        mockGetSession.mockResolvedValue({
          session: { id: "session123", factors: { user: { id: "user123", loginName: "renamed@example.com" } } },
        });
        mockGetLoginSettings.mockResolvedValue({ ignoreUnknownUsernames: true, allowLocalAuthentication: true });
        mockSearchUsers.mockResolvedValue({ result: [newOwner] });

        const { getUserByID, listAuthenticationMethodTypes } = await import("@/lib/server/zitadel");
        vi.mocked(getUserByID).mockResolvedValue({ user: newOwner } as any);
        vi.mocked(listAuthenticationMethodTypes).mockResolvedValue({
          authMethodTypes: [AuthenticationMethodType.PASSWORD],
        } as any);
      });

      test("should sign in the user that has the login name now", async () => {
        mockCreateSessionAndUpdateCookie.mockResolvedValue({
          session: { id: "newSession", factors: { user: { id: "user456", loginName: "user@example.com" } } },
          sessionCookie: { id: "newSession", token: "newToken" },
        });

        const result = await sendPassword({
          loginName: "user@example.com",
          checks: { password: { password: "correct" } } as any,
        });

        expect(result).toEqual({ redirect: "https://example.com" });
        expect(mockGetSession).toHaveBeenCalledWith(
          expect.objectContaining({ sessionId: "session123", sessionToken: "token123" }),
        );
        expect(mockSetSessionAndUpdateCookie).not.toHaveBeenCalled();
        expect(mockCreateSessionAndUpdateCookie).toHaveBeenCalledWith(
          expect.objectContaining({
            checks: {
              user: { search: { case: "userId", value: "user456" } },
              password: { password: "correct" },
            },
          }),
        );
      });

      test("should not count a wrong password for the former owner of the login name", async () => {
        mockCreateSessionAndUpdateCookie.mockRejectedValue({ error: "Failed to authenticate", failedAttempts: 1 });

        const result = await sendPassword({
          loginName: "user@example.com",
          checks: { password: { password: "wrong" } } as any,
        });

        expect(result).toEqual({ error: "errors.failedToAuthenticateNoLimit" });
        expect(mockSetSessionAndUpdateCookie).not.toHaveBeenCalled();
        expect(mockCreateSessionAndUpdateCookie).toHaveBeenCalledTimes(1);
      });
    });

    test("should sign in with a new session when the session of the cookie cannot be read", async () => {
      mockGetSession.mockRejectedValue(classified("Permission denied (QUERY-dsfr3)", Code.PermissionDenied));
      mockCreateSessionAndUpdateCookie.mockResolvedValue({
        session: { id: "newSession", factors: { user: { id: "user123", loginName: "user@example.com" } } },
        sessionCookie: { id: "newSession", token: "newToken" },
      });
      const { getUserByID, listAuthenticationMethodTypes } = await import("@/lib/server/zitadel");
      vi.mocked(getUserByID).mockResolvedValue({ user: activeUser } as any);
      vi.mocked(listAuthenticationMethodTypes).mockResolvedValue({
        authMethodTypes: [AuthenticationMethodType.PASSWORD],
      } as any);

      const result = await sendPassword({
        loginName: "user@example.com",
        checks: { password: { password: "correct" } } as any,
      });

      expect(result).toEqual({ redirect: "https://example.com" });
      expect(mockSetSessionAndUpdateCookie).not.toHaveBeenCalled();
      expect(mockCreateSessionAndUpdateCookie).toHaveBeenCalledTimes(1);
    });

    test("should not check the password of an inactive user", async () => {
      // the sessions of a deactivated user are removed, the API rejects the user check of a new session
      mockSetSessionAndUpdateCookie.mockRejectedValue(classified("Session not found", Code.NotFound));
      mockCreateSessionAndUpdateCookie.mockRejectedValue(
        classified("Errors.User.NotActive (SESSION-Gj4ko)", Code.FailedPrecondition),
      );

      const result = await sendPassword({
        loginName: "user@example.com",
        checks: { password: { password: "any" } } as any,
      });

      expect(result).toEqual({ error: "errors.couldNotCreateSessionForUser" });
      expect(mockSetSessionAndUpdateCookie).toHaveBeenCalledTimes(1);
      expect(mockCreateSessionAndUpdateCookie).toHaveBeenCalledTimes(1);
    });
  });

  test("should ask again for the second factor on a re-login of a session that recently passed it", async () => {
    // e.g. prompt=login or max_age while "Ignore unknown usernames" reuses the most recent session
    const now = { seconds: BigInt(Math.floor(Date.now() / 1000)), nanos: 0 };
    mockGetSessionCookieByLoginName.mockResolvedValue({
      id: "session123",
      token: "token123",
      organization: "org123",
    });
    mockGetLoginSettings.mockResolvedValue({
      allowLocalAuthentication: true,
      passwordCheckLifetime: { seconds: BigInt(864000), nanos: 0 },
      secondFactorCheckLifetime: { seconds: BigInt(64800), nanos: 0 },
    });
    mockSetSessionAndUpdateCookie.mockResolvedValue({
      id: "session123",
      factors: {
        user: { id: "user123", loginName: "user@example.com", organizationId: "org123" },
        password: { verifiedAt: now },
        totp: { verifiedAt: now },
      },
    });
    const { getUserByID, listAuthenticationMethodTypes } = await import("@/lib/server/zitadel");
    vi.mocked(getUserByID).mockResolvedValue({
      user: { userId: "user123", state: 1, type: { case: "human", value: { passwordChangeRequired: false } } },
    } as any);
    vi.mocked(listAuthenticationMethodTypes).mockResolvedValue({
      authMethodTypes: [AuthenticationMethodType.PASSWORD, AuthenticationMethodType.TOTP],
    } as any);

    const verifyHelper = await import("@/lib/server/verify-helper");
    vi.mocked(verifyHelper.checkPasswordChangeRequired).mockReturnValue(undefined);
    vi.mocked(verifyHelper.checkMFAFactors).mockResolvedValue({
      redirect: "/otp/time-based?loginName=user%40example.com",
    } as any);

    const result = await sendPassword({
      loginName: "user@example.com",
      checks: { password: { password: "current-password" } } as any,
    });

    expect(verifyHelper.checkMFAFactors).toHaveBeenCalled();
    expect(result).toEqual({ redirect: "/otp/time-based?loginName=user%40example.com" });
  });

  test("should ask for the second factor before a required password change", async () => {
    mockGetSessionCookieByLoginName.mockResolvedValue({
      id: "session123",
      token: "token123",
      organization: "org123",
    });
    mockGetLoginSettings.mockResolvedValue({
      allowLocalAuthentication: true,
      passwordCheckLifetime: { seconds: BigInt(864000), nanos: 0 },
    });
    mockSetSessionAndUpdateCookie.mockResolvedValue({
      id: "session123",
      factors: { user: { id: "user123", loginName: "user@example.com", organizationId: "org123" } },
    });
    const { getUserByID, listAuthenticationMethodTypes } = await import("@/lib/server/zitadel");
    vi.mocked(getUserByID).mockResolvedValue({
      user: { userId: "user123", state: 1, type: { case: "human", value: { passwordChangeRequired: true } } },
    } as any);
    vi.mocked(listAuthenticationMethodTypes).mockResolvedValue({
      authMethodTypes: [AuthenticationMethodType.PASSWORD, AuthenticationMethodType.OTP_SMS],
    } as any);

    const verifyHelper = await import("@/lib/server/verify-helper");
    vi.mocked(verifyHelper.checkPasswordChangeRequired).mockReturnValue({
      redirect: "/password/change?loginName=user%40example.com",
    });
    vi.mocked(verifyHelper.checkMFAFactors).mockResolvedValue({
      redirect: "/otp/sms?loginName=user%40example.com",
    } as any);

    const result = await sendPassword({
      loginName: "user@example.com",
      checks: { password: { password: "known-to-attacker" } } as any,
    });

    // the password change page must only be reached after the second factor
    expect(result).toEqual({ redirect: "/otp/sms?loginName=user%40example.com" });
  });
});
describe("resetPassword", () => {
  let mockHeaders: any;
  let mockGetServiceConfig: any;
  let mockSearchUsers: any;
  let mockGetLoginSettings: any;
  let mockPasswordReset: any;
  let mockGetTranslations: any;

  beforeEach(async () => {
    vi.clearAllMocks();

    const { headers } = await import("next/headers");
    const { getTranslations } = await import("next-intl/server");
    const { getServiceConfig } = await import("@/lib/server/service-url");
    const { getLoginSettings, passwordReset, searchUsers } = await import("@/lib/server/zitadel");

    mockHeaders = vi.mocked(headers);
    mockGetTranslations = vi.mocked(getTranslations);
    mockGetServiceConfig = vi.mocked(getServiceConfig);
    mockSearchUsers = vi.mocked(searchUsers);
    mockGetLoginSettings = vi.mocked(getLoginSettings);
    mockPasswordReset = vi.mocked(passwordReset);

    mockHeaders.mockResolvedValue({ get: vi.fn(() => "example.com") });
    mockGetTranslations.mockResolvedValue((key: string) => key);
    mockGetServiceConfig.mockReturnValue({ serviceConfig: { baseUrl: "https://api.example.com" } });
  });

  test("should return translated password reset not allowed error when hidePasswordReset is true", async () => {
    mockGetLoginSettings.mockResolvedValue({ hidePasswordReset: true });
    mockGetTranslations.mockResolvedValue((key: string) => {
      if (key === "errors.passwordResetNotAllowed") {
        return "translated-password-reset-not-allowed";
      }
      return key;
    });

    const result = await resetPassword({
      loginName: "user@example.com",
    });

    expect(result).toEqual({ error: "translated-password-reset-not-allowed" });
    expect(mockSearchUsers).not.toHaveBeenCalled();
    expect(mockPasswordReset).not.toHaveBeenCalled();
  });

  test("should return generic success when user not found and ignoreUnknownUsernames is true", async () => {
    mockSearchUsers.mockResolvedValue({ result: [] });
    mockGetLoginSettings.mockResolvedValue({ ignoreUnknownUsernames: true });

    const result = await resetPassword({
      loginName: "unknown@example.com",
    });

    expect(result).toEqual({});
    expect(mockPasswordReset).not.toHaveBeenCalled();
  });

  test("should add the URL-encoded request to the reset link", async () => {
    mockSearchUsers.mockResolvedValue({
      result: [{ userId: "user123", preferredLoginName: "user@example.com", type: { case: "human", value: {} } }],
    });
    mockGetLoginSettings.mockResolvedValue({});
    mockPasswordReset.mockResolvedValue({});

    await resetPassword({ loginName: "user@example.com", requestId: "oidc_1&code=injected" });

    expect(mockPasswordReset).toHaveBeenCalledWith(
      expect.objectContaining({
        urlTemplate: expect.stringMatching(
          /\/password\/set\?code={{\.Code}}&userId={{\.UserID}}&organization={{\.OrgID}}&requestId=oidc_1%26code%3Dinjected&mailId=MAIL-ID-12ch$/,
        ),
      }),
    );
  });

  test("should keep the reset link within the 200 characters the API accepts for a link template", async () => {
    vi.stubEnv("NEXT_PUBLIC_BASE_PATH", "/ui/v2/login");
    mockHeaders.mockResolvedValue({ get: vi.fn(() => "login.customer-company.example.com") });
    mockSearchUsers.mockResolvedValue({
      result: [{ userId: "user123", preferredLoginName: "user@example.com", type: { case: "human", value: {} } }],
    });
    mockGetLoginSettings.mockResolvedValue({});
    mockPasswordReset.mockResolvedValue({});

    await resetPassword({ loginName: "user@example.com", requestId: "oidc_V2_329474821345098765" });
    vi.unstubAllEnvs();

    const { urlTemplate } = mockPasswordReset.mock.calls[0][0];
    expect(urlTemplate).toContain("login.customer-company.example.com/ui/v2/login/password/set?");
    expect(urlTemplate).toContain("&requestId=oidc_V2_329474821345098765&mailId=MAIL-ID-12ch");
    expect(urlTemplate.length).toBeLessThanOrEqual(200);
  });

  test("should bind the browser before the user is looked up, so the cookie does not reveal whether the user exists", async () => {
    const { mailLinkRequestParams } = await import("@/lib/server/mail-request-proof");
    mockSearchUsers.mockResolvedValue({ result: [] });
    mockGetLoginSettings.mockResolvedValue({ ignoreUnknownUsernames: true });

    await resetPassword({ loginName: "unknown@example.com", requestId: "oidc_1" });

    expect(mailLinkRequestParams).toHaveBeenCalledWith("oidc_1");
    expect(vi.mocked(mailLinkRequestParams).mock.invocationCallOrder[0]).toBeLessThan(
      mockSearchUsers.mock.invocationCallOrder[0],
    );
  });

  describe("answers the same for every outcome when ignoreUnknownUsernames is true", () => {
    const knownUser = {
      userId: "user123",
      preferredLoginName: "user@example.com",
      details: { resourceOwner: "org123" },
      type: { case: "human", value: {} },
    };

    beforeEach(() => {
      mockGetLoginSettings.mockResolvedValue({ ignoreUnknownUsernames: true });
      mockSearchUsers.mockResolvedValue({ result: [knownUser] });
    });

    test("without passing on the API response when the link was sent", async () => {
      mockPasswordReset.mockResolvedValue({ details: { resourceOwner: "org123" } });

      expect(await resetPassword({ loginName: "user@example.com" })).toEqual({});
      expect(mockPasswordReset).toHaveBeenCalledTimes(1);
    });

    test("when sending the link fails", async () => {
      mockPasswordReset.mockRejectedValue(new Error("user has no email"));

      expect(await resetPassword({ loginName: "user@example.com" })).toEqual({});
    });

    test("after the same minimum time", async () => {
      const { waitUntilElapsed } = await import("@/lib/server/enumeration-protection");
      mockPasswordReset.mockResolvedValue({});

      await resetPassword({ loginName: "user@example.com" });
      mockSearchUsers.mockResolvedValue({ result: [] });
      await resetPassword({ loginName: "unknown@example.com" });

      const calls = vi.mocked(waitUntilElapsed).mock.calls;
      expect(calls).toHaveLength(2);
      expect(calls[0][1]).toBe(calls[1][1]);
    });
  });

  describe("the organization of the user hides the password reset", () => {
    const userInOrgD = {
      userId: "user123",
      preferredLoginName: "DEC1234",
      details: { resourceOwner: "orgD" },
      type: { case: "human", value: {} },
    };

    const settingsWith = (ignoreUnknownUsernames: boolean) => {
      mockGetLoginSettings.mockImplementation(async ({ organization }: { organization?: string }) =>
        organization === "orgD" ? { hidePasswordReset: true } : { ignoreUnknownUsernames, hidePasswordReset: false },
      );
      mockSearchUsers.mockResolvedValue({ result: [userInOrgD] });
    };

    test("sends nothing and answers like for an unknown user when ignoreUnknownUsernames is true", async () => {
      settingsWith(true);

      const known = await resetPassword({ loginName: "DEC1234", defaultOrganization: "orgA" });
      mockSearchUsers.mockResolvedValue({ result: [] });
      const unknown = await resetPassword({ loginName: "unknown", defaultOrganization: "orgA" });

      expect(known).toEqual({});
      expect(known).toEqual(unknown);
      expect(mockPasswordReset).not.toHaveBeenCalled();
    });

    test("sends nothing and returns the not allowed error when ignoreUnknownUsernames is false", async () => {
      settingsWith(false);

      const result = await resetPassword({ loginName: "DEC1234", defaultOrganization: "orgA" });

      expect(result).toEqual({ error: "errors.passwordResetNotAllowed" });
      expect(mockPasswordReset).not.toHaveBeenCalled();
    });

    test("still sends the link for a user of an organization that offers the reset", async () => {
      settingsWith(true);
      mockSearchUsers.mockResolvedValue({ result: [{ ...userInOrgD, details: { resourceOwner: "orgE" } }] });
      mockPasswordReset.mockResolvedValue({});

      expect(await resetPassword({ loginName: "ENT1234", defaultOrganization: "orgA" })).toEqual({});
      expect(mockPasswordReset).toHaveBeenCalledTimes(1);
    });
  });

  test("should read the login settings of an organization only once", async () => {
    mockGetLoginSettings.mockResolvedValue({ ignoreUnknownUsernames: false });
    mockSearchUsers.mockResolvedValue({
      result: [
        {
          userId: "user123",
          preferredLoginName: "user@example.com",
          details: { resourceOwner: "org123" },
          type: { case: "human", value: {} },
        },
      ],
    });
    mockPasswordReset.mockResolvedValue({});

    // request, enumeration protection and the user all point to the same organization
    await resetPassword({ loginName: "user@example.com", organization: "org123" });
    expect(mockGetLoginSettings).toHaveBeenCalledTimes(1);

    // without an organization in the request: the instance settings and the ones of the user's organization
    mockGetLoginSettings.mockClear();
    await resetPassword({ loginName: "user@example.com" });
    expect(mockGetLoginSettings).toHaveBeenCalledTimes(2);
  });

  test("should return an error when sending the link fails and ignoreUnknownUsernames is false", async () => {
    mockGetLoginSettings.mockResolvedValue({ ignoreUnknownUsernames: false });
    mockSearchUsers.mockResolvedValue({
      result: [{ userId: "user123", preferredLoginName: "user@example.com", type: { case: "human", value: {} } }],
    });
    mockPasswordReset.mockRejectedValue(new Error("user has no email"));

    expect(await resetPassword({ loginName: "user@example.com" })).toEqual({ error: "errors.couldNotSendResetLink" });
  });

  test("should return specific error when user not found and ignoreUnknownUsernames is false", async () => {
    mockSearchUsers.mockResolvedValue({ result: [] });
    mockGetLoginSettings.mockResolvedValue({ ignoreUnknownUsernames: false });

    const result = await resetPassword({
      loginName: "unknown@example.com",
    });

    expect(result).toEqual({ error: "errors.couldNotSendResetLink" });
    expect(mockPasswordReset).not.toHaveBeenCalled();
  });

  // Regression tests for: https://github.com/zitadel/zitadel/issues/12025
  // See the equivalent sendPassword tests above; the same post-discovery check guards the reset link.
  test("should send the reset link for a differently cased login name when login with email and phone are disabled", async () => {
    mockSearchUsers.mockResolvedValue({
      result: [{ userId: "user123", preferredLoginName: "jackson@example.com", type: { case: "human", value: {} } }],
    });
    mockGetLoginSettings.mockResolvedValue({
      disableLoginWithEmail: true,
      disableLoginWithPhone: true,
    });
    mockPasswordReset.mockResolvedValue({});

    const result = await resetPassword({
      loginName: "Jackson@Example.com",
    });

    expect(result).toEqual({});
    expect(mockPasswordReset).toHaveBeenCalledWith(expect.objectContaining({ userId: "user123" }));
  });

  test("should send the reset link for a differently cased email when login with phone is disabled", async () => {
    mockSearchUsers.mockResolvedValue({
      result: [
        {
          userId: "user123",
          preferredLoginName: "jackson",
          type: { case: "human", value: { email: { email: "jackson@example.com" } } },
        },
      ],
    });
    mockGetLoginSettings.mockResolvedValue({ disableLoginWithPhone: true });
    mockPasswordReset.mockResolvedValue({});

    const result = await resetPassword({
      loginName: "Jackson@Example.com",
    });

    expect(result).toEqual({});
    expect(mockPasswordReset).toHaveBeenCalledWith(expect.objectContaining({ userId: "user123" }));
  });

  test("should still reject a login name that does not match the discovered user", async () => {
    mockSearchUsers.mockResolvedValue({
      result: [{ userId: "user123", preferredLoginName: "jackson@example.com", type: { case: "human", value: {} } }],
    });
    mockGetLoginSettings.mockResolvedValue({
      disableLoginWithEmail: true,
      disableLoginWithPhone: true,
    });

    const result = await resetPassword({
      loginName: "someone-else@example.com",
    });

    expect(result).toEqual({ error: "errors.couldNotSendResetLink" });
    expect(mockPasswordReset).not.toHaveBeenCalled();
  });
});

describe("changePassword", () => {
  let mockHeaders: any;
  let mockGetServiceConfig: any;
  let mockGetUserByID: any;
  let mockGetLoginSettings: any;
  let mockSetUserPassword: any;

  beforeEach(async () => {
    vi.clearAllMocks();

    const { headers } = await import("next/headers");
    const { getServiceConfig } = await import("@/lib/server/service-url");
    const { getUserByID, getLoginSettings, setUserPassword } = await import("@/lib/server/zitadel");

    mockHeaders = vi.mocked(headers);
    mockGetServiceConfig = vi.mocked(getServiceConfig);
    mockGetUserByID = vi.mocked(getUserByID);
    mockGetLoginSettings = vi.mocked(getLoginSettings);
    mockSetUserPassword = vi.mocked(setUserPassword);

    mockHeaders.mockResolvedValue({ get: vi.fn(() => "example.com") });
    mockGetServiceConfig.mockReturnValue({ serviceConfig: { baseUrl: "https://api.example.com" } });
  });

  test("should return generic error when user not found and ignoreUnknownUsernames is true", async () => {
    mockGetUserByID.mockResolvedValue({}); // User not found
    mockGetLoginSettings.mockResolvedValue({ ignoreUnknownUsernames: true });

    const result = await changePassword({
      userId: "unknown",
      password: "newpassword",
    });

    expect(result).toEqual({ error: "set.errors.couldNotSetPassword" });
    expect(mockSetUserPassword).not.toHaveBeenCalled();
  });

  test("should return specific error when user not found and ignoreUnknownUsernames is false", async () => {
    mockGetUserByID.mockResolvedValue({}); // User not found
    mockGetLoginSettings.mockResolvedValue({ ignoreUnknownUsernames: false });

    const result = await changePassword({
      userId: "unknown",
      password: "newpassword",
    });

    expect(result).toEqual({ error: "errors.couldNotSendResetLink" });
    expect(mockSetUserPassword).not.toHaveBeenCalled();
  });

  describe("by login name", () => {
    let mockSearchUsers: any;
    const generic = { error: "set.errors.couldNotSetPassword" };

    beforeEach(async () => {
      const { searchUsers } = await import("@/lib/server/zitadel");
      mockSearchUsers = vi.mocked(searchUsers);
      mockGetLoginSettings.mockResolvedValue({ ignoreUnknownUsernames: true });
      mockSearchUsers.mockResolvedValue({ result: [{ userId: "user123", preferredLoginName: "user@example.com" }] });
    });

    test("sets the password of the user the login name resolves to", async () => {
      mockSetUserPassword.mockResolvedValue({});

      const result = await changePassword({ loginName: "user@example.com", code: "123456", password: "newpassword" });

      expect(result).toEqual({});
      expect(mockGetUserByID).not.toHaveBeenCalled();
      expect(mockSetUserPassword).toHaveBeenCalledWith(
        expect.objectContaining({ userId: "user123", code: "123456", password: "newpassword" }),
      );
    });

    test("answers the same for an unknown user, a wrong code and a rejected password", async () => {
      mockSetUserPassword.mockRejectedValue(new Error("invalid code"));
      const wrongCode = await changePassword({ loginName: "user@example.com", code: "000000", password: "newpassword" });

      mockSetUserPassword.mockResolvedValue({ error: "Errors.User.NotInitialised" });
      const rejected = await changePassword({ loginName: "user@example.com", code: "123456", password: "newpassword" });

      mockSearchUsers.mockResolvedValue({ result: [] });
      const unknown = await changePassword({ loginName: "unknown@example.com", code: "000000", password: "newpassword" });

      expect(wrongCode).toEqual(generic);
      expect(rejected).toEqual(generic);
      expect(unknown).toEqual(generic);
    });

    test("does not set a password without a code for a user who has an authentication method", async () => {
      const { listAuthenticationMethodTypes } = await import("@/lib/server/zitadel");
      vi.mocked(listAuthenticationMethodTypes).mockResolvedValue({
        authMethodTypes: [AuthenticationMethodType.PASSWORD],
      } as any);

      const result = await changePassword({ loginName: "user@example.com", password: "newpassword" });

      expect(result).toEqual(generic);
      expect(mockSetUserPassword).not.toHaveBeenCalled();
    });
  });
});

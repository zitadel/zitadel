import {
  clearSession,
  continueWithSession,
  skipMFAAndContinueWithNextUrl,
  updateOrCreateSession,
} from "@/lib/actions/session";
import { SessionUpdatedError } from "@/lib/server/challenges";
import { Code } from "@connectrpc/connect";
import { UserVerificationRequirement } from "@zitadel/proto/zitadel/session/v2/challenge_pb";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const mockLogger = vi.hoisted(() => ({
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));

vi.mock("@/lib/server/logger", () => ({
  createLogger: () => mockLogger,
}));

vi.mock("@zitadel/client", async () => {
  const { Code } = await import("@connectrpc/connect");
  return {
    Code,
    create: vi.fn((_schema: unknown, data: unknown) => data),
    Duration: {},
    timestampDate: (timestamp: { seconds: bigint }) => new Date(Number(timestamp.seconds) * 1000),
  };
});

vi.mock("@/lib/server/zitadel", () => ({
  deleteSession: vi.fn(),
  getLoginSettings: vi.fn(),
  getSecuritySettings: vi.fn(),
  humanMFAInitSkipped: vi.fn(),
  listUsers: vi.fn(),
}));

vi.mock("@/lib/server/session-cookie", () => ({
  createSessionAndUpdateCookie: vi.fn(),
  setSessionAndUpdateCookie: vi.fn(),
}));

vi.mock("@/lib/server/cookies", () => ({
  getMostRecentSessionCookie: vi.fn(),
  getSessionCookieById: vi.fn(),
  getSessionCookieByLoginName: vi.fn(),
  removeSessionFromCookie: vi.fn(),
}));

vi.mock("@/lib/server/service-url", () => ({
  getServiceConfig: vi.fn(() => ({ serviceConfig: { baseUrl: "https://example.com" } })),
}));

vi.mock("@/lib/actions/flow", () => ({
  completeFlowOrGetUrl: vi.fn(),
}));

vi.mock("@/lib/server/session", async () => {
  const actual = await vi.importActual<typeof import("@/lib/server/session")>("@/lib/server/session");
  return {
    getPendingPasswordChange: vi.fn(),
    isSessionValid: vi.fn(),
    getSessionValidity: vi.fn(),
    loadSession: vi.fn(),
    reportMissingSessionCookie: vi.fn(),
    resolveSession: vi.fn(),
    hasVerifiedPrimaryFactor: actual.hasVerifiedPrimaryFactor,
    SESSION_RESOLUTION_MESSAGE_KEYS: actual.SESSION_RESOLUTION_MESSAGE_KEYS,
  };
});

vi.mock("@/lib/server/mfa-helper", () => ({
  shouldEnforceMFA: vi.fn(() => false),
}));

vi.mock("@/lib/server/host", () => ({
  getPublicHost: vi.fn(() => "test.com"),
  getPublicHostWithProtocol: vi.fn(() => "https://test.com"),
}));

vi.mock("@/lib/server/mail-request-proof", () => ({
  mailLinkRequestParams: vi.fn(async (requestId?: string) =>
    requestId ? `&requestId=${encodeURIComponent(requestId)}&mailId=MAIL-ID-12ch` : "",
  ),
}));

vi.mock("@/lib/actions/loginname", () => ({
  sendLoginname: vi.fn(),
}));

vi.mock("next-intl/server", () => ({
  getTranslations: vi.fn(async () => (key: string) => key),
}));

vi.mock("next/headers", () => ({
  headers: vi.fn(() => new Headers()),
}));

vi.mock("@/lib/server/grpc/interceptors/error-classification", () => ({
  isClassifiedError: (error: unknown) => error !== null && typeof error === "object" && "code" in error,
}));

const cookie = { id: "session-1", token: "token-1", loginName: "user@example.com" };

describe("clearSession", () => {
  let deleteSession: any;
  let getSecuritySettings: any;
  let getSessionCookieById: any;
  let removeSessionFromCookie: any;

  beforeEach(async () => {
    vi.clearAllMocks();
    const zitadel = await import("@/lib/server/zitadel");
    const cookies = await import("@/lib/server/cookies");
    deleteSession = vi.mocked(zitadel.deleteSession);
    getSecuritySettings = vi.mocked(zitadel.getSecuritySettings);
    getSessionCookieById = vi.mocked(cookies.getSessionCookieById);
    removeSessionFromCookie = vi.mocked(cookies.removeSessionFromCookie);

    getSessionCookieById.mockResolvedValue(cookie);
    getSecuritySettings.mockResolvedValue({ embeddedIframe: { enabled: true } });
  });

  test("terminates the session and keeps the cookie entry by default", async () => {
    deleteSession.mockResolvedValue({ details: {} });

    const res = await clearSession({ sessionId: "session-1" });

    expect(res).toBeUndefined();
    expect(deleteSession).toHaveBeenCalledWith(expect.objectContaining({ sessionId: "session-1", sessionToken: "token-1" }));
    expect(removeSessionFromCookie).not.toHaveBeenCalled();
  });

  test("prunes the cookie entry by default when the server rejects the cookie token (session gone or token stale)", async () => {
    deleteSession.mockRejectedValue({ code: Code.PermissionDenied });

    const res = await clearSession({ sessionId: "session-1" });

    expect(res).toBeUndefined();
    expect(removeSessionFromCookie).toHaveBeenCalledWith({ session: cookie, iFrameEnabled: true });
  });

  test("deletes the session and prunes the cookie entry when the account is removed", async () => {
    deleteSession.mockResolvedValue({ details: {} });

    const res = await clearSession({ sessionId: "session-1", keepAccount: false });

    expect(res).toBeUndefined();
    expect(deleteSession).toHaveBeenCalledWith(expect.objectContaining({ sessionId: "session-1", sessionToken: "token-1" }));
    expect(removeSessionFromCookie).toHaveBeenCalledWith({ session: cookie, iFrameEnabled: true });
  });

  test("prunes the cookie entry of a removed account when the server rejects the cookie token (session gone or token stale)", async () => {
    deleteSession.mockRejectedValue({ code: Code.PermissionDenied });

    const res = await clearSession({ sessionId: "session-1", keepAccount: false });

    expect(res).toBeUndefined();
    expect(removeSessionFromCookie).toHaveBeenCalledWith({ session: cookie, iFrameEnabled: true });
  });

  test("keeps the cookie entry and reports an error on any other failure", async () => {
    deleteSession.mockRejectedValue({ code: Code.Unavailable });

    const res = await clearSession({ sessionId: "session-1", keepAccount: false });

    expect(res).toEqual({ error: "couldNotClearSession" });
    expect(removeSessionFromCookie).not.toHaveBeenCalled();
  });

  test("attempts the server-side delete even when security settings cannot be loaded", async () => {
    deleteSession.mockResolvedValue({ details: {} });
    getSecuritySettings.mockRejectedValue(new Error("settings unavailable"));

    await expect(clearSession({ sessionId: "session-1", keepAccount: false })).rejects.toThrow("settings unavailable");

    expect(deleteSession).toHaveBeenCalledTimes(1);
    expect(removeSessionFromCookie).not.toHaveBeenCalled();
  });

  test("does nothing when the session id is not in the cookie", async () => {
    getSessionCookieById.mockResolvedValue(undefined);

    const res = await clearSession({ sessionId: "unknown" });

    expect(res).toBeUndefined();
    expect(deleteSession).not.toHaveBeenCalled();
  });
});

describe("updateOrCreateSession", () => {
  const sessionCookie = { id: "session-1", token: "token-1", loginName: "user@example.com", organization: "org-1" };
  const inFuture = { seconds: BigInt(Math.floor(Date.now() / 1000) + 3600) };
  const inPast = { seconds: BigInt(Math.floor(Date.now() / 1000) - 3600) };
  const passwordVerified = {
    id: "session-1",
    expirationDate: inFuture,
    factors: { user: { id: "user-1" }, password: { verifiedAt: inPast } },
  };
  const userOnly = { id: "session-1", expirationDate: inFuture, factors: { user: { id: "user-1" } } };

  const totpCheck = { totp: { code: "123456" } } as any;
  const webAuthNCheck = { webAuthN: { credentialAssertionData: {} } } as any;
  const smsChallenge = { otpSms: {} } as any;
  // what LoginPasskey requests: user verification is required for a passkey login and discouraged for U2F
  const passkeyChallenge = {
    webAuthN: { domain: "test.com", userVerificationRequirement: UserVerificationRequirement.REQUIRED },
  } as any;
  const u2fChallenge = {
    webAuthN: { domain: "test.com", userVerificationRequirement: UserVerificationRequirement.DISCOURAGED },
  } as any;

  let getSessionCookieByLoginName: any;
  let getSessionCookieById: any;
  let getMostRecentSessionCookie: any;
  let setSessionAndUpdateCookie: any;
  let createSessionAndUpdateCookie: any;
  let listUsers: any;
  let reportMissingSessionCookie: any;
  let resolveSession: any;

  beforeEach(async () => {
    vi.clearAllMocks();
    const zitadel = await import("@/lib/server/zitadel");
    const cookies = await import("@/lib/server/cookies");
    const serverCookie = await import("@/lib/server/session-cookie");
    const sessionLib = await import("@/lib/server/session");

    getSessionCookieByLoginName = vi.mocked(cookies.getSessionCookieByLoginName);
    getSessionCookieById = vi.mocked(cookies.getSessionCookieById);
    getMostRecentSessionCookie = vi.mocked(cookies.getMostRecentSessionCookie);
    setSessionAndUpdateCookie = vi.mocked(serverCookie.setSessionAndUpdateCookie);
    createSessionAndUpdateCookie = vi.mocked(serverCookie.createSessionAndUpdateCookie);
    listUsers = vi.mocked(zitadel.listUsers);
    reportMissingSessionCookie = vi.mocked(sessionLib.reportMissingSessionCookie);
    resolveSession = vi.mocked(sessionLib.resolveSession);

    vi.mocked(zitadel.getLoginSettings).mockResolvedValue({} as any);
    getSessionCookieByLoginName.mockResolvedValue(sessionCookie);
    resolveSession.mockResolvedValue({ session: passwordVerified });
    listUsers.mockResolvedValue({ details: { totalResult: BigInt(1) }, result: [{ userId: "user-1" }] });
    createSessionAndUpdateCookie.mockResolvedValue({
      session: { id: "session-2", factors: { user: { id: "user-1" } } },
      sessionCookie: { ...sessionCookie, id: "session-2" },
      challenges: undefined,
    });
  });

  describe("no cookie entry for the session", () => {
    beforeEach(() => {
      getSessionCookieByLoginName.mockResolvedValue(undefined);
      getSessionCookieById.mockResolvedValue(undefined);
      getMostRecentSessionCookie.mockResolvedValue(undefined);
      reportMissingSessionCookie.mockResolvedValue("cookie_missing");
    });

    test.each([
      ["a TOTP check", { checks: totpCheck }],
      ["an SMS challenge", { challenges: smsChallenge }],
      // U2F is a second factor too: a new session would end up with the user and U2F, without a first factor
      ["a U2F challenge", { challenges: u2fChallenge }],
      ["a WebAuthN challenge without a user verification requirement", { challenges: { webAuthN: {} } as any }],
      // an assertion answers the challenge of the session that got lost
      ["a WebAuthN assertion", { checks: webAuthNCheck }],
    ])("does not create a session for %s and reports the session as lost", async (_name, step) => {
      const res = await updateOrCreateSession({ loginName: "user@example.com", organization: "org-1", ...step });

      expect(res).toEqual({ error: "sessionResolution.cookieMissing", sessionLost: true });
      expect(reportMissingSessionCookie).toHaveBeenCalledWith("update_session", {
        by: "loginName",
        loginName: "user@example.com",
        organization: "org-1",
      });
      expect(createSessionAndUpdateCookie).not.toHaveBeenCalled();
      expect(setSessionAndUpdateCookie).not.toHaveBeenCalled();
    });

    // The miss is explained for the lookup that was used: by id and for the most recent entry the
    // organization is not part of it.
    test("reports the session as lost when neither a login name nor a cookie entry identifies it", async () => {
      reportMissingSessionCookie.mockResolvedValue("session_entry_not_found");

      const res = await updateOrCreateSession({
        sessionId: "session-1",
        organization: "org-1",
        challenges: passkeyChallenge,
      });

      expect(res).toEqual({ error: "sessionResolution.entryNotFound", sessionLost: true });
      expect(getSessionCookieById).toHaveBeenCalledWith({ sessionId: "session-1" });
      expect(reportMissingSessionCookie).toHaveBeenCalledWith("update_session", { by: "id", sessionId: "session-1" });
      expect(createSessionAndUpdateCookie).not.toHaveBeenCalled();
    });

    test("reports the session as lost when the request names no session and the cookie holds none", async () => {
      const res = await updateOrCreateSession({ organization: "org-1", challenges: passkeyChallenge });

      expect(res).toEqual({ error: "sessionResolution.cookieMissing", sessionLost: true });
      expect(getMostRecentSessionCookie).toHaveBeenCalled();
      expect(reportMissingSessionCookie).toHaveBeenCalledWith("update_session", { by: "mostRecent" });
      expect(createSessionAndUpdateCookie).not.toHaveBeenCalled();
    });

    test("still creates the session that starts a passkey login", async () => {
      setSessionAndUpdateCookie.mockResolvedValue({ id: "session-2", factors: { user: { id: "user-1" } } });

      const res = await updateOrCreateSession({ loginName: "user@example.com", challenges: passkeyChallenge });

      expect(createSessionAndUpdateCookie).toHaveBeenCalledTimes(1);
      expect(reportMissingSessionCookie).not.toHaveBeenCalled();
      expect(res).toMatchObject({ sessionId: "session-2" });
    });
  });

  describe("the session update fails", () => {
    const updateError = { code: Code.InvalidArgument };

    beforeEach(() => {
      setSessionAndUpdateCookie.mockRejectedValue(updateError);
    });

    test.each([
      ["a TOTP check (e.g. a wrong code)", { checks: totpCheck }],
      ["a U2F challenge", { challenges: u2fChallenge }],
      ["a WebAuthN assertion", { checks: webAuthNCheck }],
    ])("rethrows for %s while the session is intact", async (_name, step) => {
      resolveSession.mockResolvedValue({ session: passwordVerified });

      await expect(updateOrCreateSession({ loginName: "user@example.com", ...step })).rejects.toBe(updateError);

      expect(resolveSession).toHaveBeenCalledWith({ baseUrl: "https://example.com" }, sessionCookie, "update_session");
      expect(createSessionAndUpdateCookie).not.toHaveBeenCalled();
    });

    test.each([
      ["session_token_rejected", "sessionResolution.cookieInvalid"],
      ["server_session_not_found", "sessionResolution.sessionNotFound"],
    ])("returns %s in a second factor step instead of creating a session", async (reason, message) => {
      resolveSession.mockResolvedValue({ reason });

      const res = await updateOrCreateSession({ loginName: "user@example.com", challenges: smsChallenge });

      // the step is refused before the update, as the session cannot be confirmed
      expect(res).toEqual({ error: message, sessionLost: true });
      expect(setSessionAndUpdateCookie).not.toHaveBeenCalled();
      expect(createSessionAndUpdateCookie).not.toHaveBeenCalled();
      expect(mockLogger.warn).toHaveBeenCalledWith(
        expect.stringContaining("LOGIN_SECOND_FACTOR_REFUSED"),
        expect.objectContaining({ code: "LOGIN_SECOND_FACTOR_REFUSED", reason, sessionId: "session-1" }),
      );
    });

    test.each([
      ["a U2F challenge", { challenges: u2fChallenge }],
      ["a WebAuthN assertion", { checks: webAuthNCheck }],
    ])("reports the session as lost for %s when the session is gone", async (_name, step) => {
      resolveSession.mockResolvedValue({ reason: "server_session_not_found" });

      const res = await updateOrCreateSession({ loginName: "user@example.com", ...step });

      expect(res).toEqual({ error: "sessionResolution.sessionNotFound", sessionLost: true });
      expect(listUsers).not.toHaveBeenCalled();
      expect(createSessionAndUpdateCookie).not.toHaveBeenCalled();
    });

    // The re-fetch failed for another reason than NotFound or PermissionDenied (e.g. the API is
    // unavailable): the session may still be valid, so it is neither replaced nor reported as lost.
    // A second factor step is not even attempted then: whether the first factor was verified is unknown.
    test.each([
      ["a second factor step", { challenges: smsChallenge }],
      ["a U2F step", { challenges: u2fChallenge }],
    ])("does not attempt %s when it is unknown whether the session still exists", async (_name, step) => {
      resolveSession.mockResolvedValue({ reason: "session_lookup_failed" });

      const res = await updateOrCreateSession({ loginName: "user@example.com", ...step });

      expect(res).toEqual({ error: "sessionResolution.lookupFailed" });
      expect(setSessionAndUpdateCookie).not.toHaveBeenCalled();
      expect(createSessionAndUpdateCookie).not.toHaveBeenCalled();
    });

    test.each([
      ["a step that starts a passkey login", { challenges: passkeyChallenge }],
      ["a WebAuthN assertion", { checks: webAuthNCheck }],
    ])("rethrows in %s when it is unknown whether the session still exists", async (_name, step) => {
      resolveSession.mockResolvedValue({ reason: "session_lookup_failed" });

      await expect(updateOrCreateSession({ loginName: "user@example.com", ...step })).rejects.toBe(updateError);

      expect(listUsers).not.toHaveBeenCalled();
      expect(createSessionAndUpdateCookie).not.toHaveBeenCalled();
      expect(mockLogger.warn).not.toHaveBeenCalledWith(
        expect.stringContaining("LOGIN_SESSION_UPDATE_FAILED"),
        expect.anything(),
      );
    });

    test("reports an expired session in a second factor step as ended", async () => {
      resolveSession.mockResolvedValue({ session: { ...passwordVerified, expirationDate: inPast } });

      const res = await updateOrCreateSession({ loginName: "user@example.com", checks: totpCheck });

      expect(res).toEqual({ error: "sessionResolution.sessionNotFound", sessionLost: true });
      expect(setSessionAndUpdateCookie).not.toHaveBeenCalled();
      expect(createSessionAndUpdateCookie).not.toHaveBeenCalled();
      expect(mockLogger.warn).toHaveBeenCalledWith(
        expect.stringContaining("LOGIN_SECOND_FACTOR_REFUSED"),
        expect.objectContaining({ firstFactorVerified: true }),
      );
    });

    test("reports an expired session in a WebAuthN assertion as ended", async () => {
      resolveSession.mockResolvedValue({ session: { ...passwordVerified, expirationDate: inPast } });

      const res = await updateOrCreateSession({ loginName: "user@example.com", checks: webAuthNCheck });

      expect(res).toEqual({ error: "sessionResolution.sessionNotFound", sessionLost: true });
      expect(createSessionAndUpdateCookie).not.toHaveBeenCalled();
      expect(mockLogger.warn).toHaveBeenCalledWith(
        expect.stringContaining("LOGIN_SESSION_UPDATE_FAILED"),
        expect.objectContaining({ expired: true, grpcCode: Code.InvalidArgument }),
      );
    });

    test("does not load the session a second time when a second factor step fails", async () => {
      await expect(updateOrCreateSession({ loginName: "user@example.com", checks: totpCheck })).rejects.toBe(updateError);

      expect(resolveSession).toHaveBeenCalledTimes(1);
    });

    test("does not replace a valid session with a verified first factor outside a second factor step", async () => {
      resolveSession.mockResolvedValue({ session: passwordVerified });

      await expect(updateOrCreateSession({ loginName: "user@example.com", challenges: passkeyChallenge })).rejects.toBe(
        updateError,
      );

      expect(listUsers).not.toHaveBeenCalled();
      expect(createSessionAndUpdateCookie).not.toHaveBeenCalled();
    });

    test.each([
      ["only holds the user check", { session: userOnly }],
      ["can no longer be resolved", { reason: "server_session_not_found" }],
      // a returning user whose cookie still holds an old session must be able to start a passkey login
      ["has expired", { session: { ...passwordVerified, expirationDate: inPast } }],
    ])("creates a new session when the existing one %s and a passkey login starts", async (_name, existing) => {
      resolveSession.mockResolvedValue(existing);

      const res = await updateOrCreateSession({ loginName: "user@example.com", challenges: passkeyChallenge });

      expect(createSessionAndUpdateCookie).toHaveBeenCalledTimes(1);
      expect(res).toMatchObject({ sessionId: "session-2" });
    });
  });

  test("updates the session of the cookie entry", async () => {
    setSessionAndUpdateCookie.mockResolvedValue(passwordVerified);

    const res = await updateOrCreateSession({ loginName: "user@example.com", organization: "org-1", checks: totpCheck });

    expect(getSessionCookieByLoginName).toHaveBeenCalledWith({ loginName: "user@example.com", organization: "org-1" });
    expect(setSessionAndUpdateCookie).toHaveBeenCalledWith(expect.objectContaining({ recentCookie: sessionCookie }));
    expect(res).toMatchObject({ sessionId: "session-1" });
  });

  describe("second factor steps need a verified first factor", () => {
    const emailChallenge = { otpEmail: {} } as any;

    beforeEach(() => {
      setSessionAndUpdateCookie.mockResolvedValue(passwordVerified);
    });

    test.each([
      ["an SMS challenge", { challenges: smsChallenge }],
      ["an email challenge", { challenges: emailChallenge }],
      ["a U2F challenge", { challenges: u2fChallenge }],
      ["a TOTP check", { checks: totpCheck }],
      ["an SMS code check", { checks: { otpSms: { code: "123456" } } as any }],
      ["an email code check", { checks: { otpEmail: { code: "123456" } } as any }],
    ])("refuses %s on a session that only identifies the user", async (_name, step) => {
      resolveSession.mockResolvedValue({ session: userOnly });

      const res = await updateOrCreateSession({ loginName: "user@example.com", ...step });

      expect(res).toEqual({ error: "sessionResolution.sessionNotFound", sessionLost: true });
      expect(resolveSession).toHaveBeenCalledWith({ baseUrl: "https://example.com" }, sessionCookie, "update_session");
      expect(setSessionAndUpdateCookie).not.toHaveBeenCalled();
      expect(createSessionAndUpdateCookie).not.toHaveBeenCalled();
      expect(mockLogger.warn).toHaveBeenCalledWith(
        expect.stringContaining("LOGIN_SECOND_FACTOR_REFUSED"),
        expect.objectContaining({ sessionId: "session-1", firstFactorVerified: false }),
      );
    });

    // a WebAuthN check without user verification is a U2F check, not a first factor
    test("refuses an SMS challenge on a session with a WebAuthN check without user verification", async () => {
      resolveSession.mockResolvedValue({
        session: { ...userOnly, factors: { ...userOnly.factors, webAuthN: { verifiedAt: inPast, userVerified: false } } },
      });

      const res = await updateOrCreateSession({ loginName: "user@example.com", challenges: smsChallenge });

      expect(res).toEqual({ error: "sessionResolution.sessionNotFound", sessionLost: true });
      expect(setSessionAndUpdateCookie).not.toHaveBeenCalled();
    });

    test.each([
      ["a password", { password: { verifiedAt: inPast } }],
      ["an identity provider", { intent: { verifiedAt: inPast } }],
      ["a passkey", { webAuthN: { verifiedAt: inPast, userVerified: true } }],
    ])("requests the SMS challenge on a session verified with %s", async (_name, factor) => {
      resolveSession.mockResolvedValue({ session: { ...userOnly, factors: { ...userOnly.factors, ...factor } } });

      const res = await updateOrCreateSession({ loginName: "user@example.com", challenges: smsChallenge });

      expect(setSessionAndUpdateCookie).toHaveBeenCalledTimes(1);
      expect(res).toMatchObject({ sessionId: "session-1" });
    });

    // the passkey login runs on a session without a first factor: its challenge and its assertion are not second factor steps
    test.each([
      ["challenge", { challenges: passkeyChallenge }],
      ["assertion", { checks: webAuthNCheck }],
    ])("does not look at the first factor for the %s of a passkey login", async (_name, step) => {
      resolveSession.mockResolvedValue({ session: userOnly });

      const res = await updateOrCreateSession({ loginName: "user@example.com", ...step });

      expect(resolveSession).not.toHaveBeenCalled();
      expect(setSessionAndUpdateCookie).toHaveBeenCalledTimes(1);
      expect(res).toMatchObject({ sessionId: "session-1" });
    });
  });
});

// Server actions are public endpoints: these tests send what a direct POST could send, including
// fields that are not part of the command types.
describe("server actions resolve the session from the caller's cookie", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const authenticatedSession = {
    id: "session-1",
    factors: {
      user: { id: "user-1", loginName: "user@example.com", organizationId: "org-1" },
      password: { verifiedAt: { seconds: BigInt(1) } },
    },
  };

  let zitadel: any;
  let cookies: any;
  let sessionLib: any;
  let mfaHelper: any;
  let cookieHelpers: any;
  let client: any;

  beforeEach(async () => {
    vi.clearAllMocks();
    zitadel = vi.mocked(await import("@/lib/server/zitadel"));
    cookies = vi.mocked(await import("@/lib/server/cookies"));
    sessionLib = vi.mocked(await import("@/lib/server/session"));
    mfaHelper = vi.mocked(await import("@/lib/server/mfa-helper"));
    cookieHelpers = vi.mocked(await import("@/lib/server/session-cookie"));
    client = vi.mocked(await import("@/lib/actions/flow"));

    cookies.getSessionCookieById.mockResolvedValue({ ...cookie, organization: "org-1" });
    sessionLib.loadSession.mockResolvedValue(authenticatedSession);
    sessionLib.resolveSession.mockResolvedValue({ session: authenticatedSession });
    zitadel.getLoginSettings.mockResolvedValue({});
    client.completeFlowOrGetUrl.mockResolvedValue({ redirect: "/signedin" });
  });

  describe("skipMFAAndContinueWithNextUrl", () => {
    test("marks the user of the caller's session, not a user id from the request", async () => {
      const res = await skipMFAAndContinueWithNextUrl({ sessionId: "session-1", userId: "victim-user" } as any);

      expect(sessionLib.loadSession).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ token: "token-1" }));
      expect(zitadel.humanMFAInitSkipped).toHaveBeenCalledWith(expect.objectContaining({ userId: "user-1" }));
      expect(res).toEqual({ redirect: "/signedin" });
    });

    test("rejects a caller without a session cookie", async () => {
      cookies.getSessionCookieById.mockResolvedValue(undefined);

      const res = await skipMFAAndContinueWithNextUrl({ sessionId: "victim-session", userId: "victim-user" } as any);

      expect(res).toEqual({ error: expect.any(String) });
      expect(zitadel.humanMFAInitSkipped).not.toHaveBeenCalled();
    });

    test("rejects a session without a verified primary factor", async () => {
      sessionLib.loadSession.mockResolvedValue({
        ...authenticatedSession,
        factors: { user: authenticatedSession.factors.user },
      });

      const res = await skipMFAAndContinueWithNextUrl({ sessionId: "session-1" });

      expect(res).toEqual({ error: expect.any(String) });
      expect(zitadel.humanMFAInitSkipped).not.toHaveBeenCalled();
    });

    test("rejects when the login policy enforces MFA", async () => {
      mfaHelper.shouldEnforceMFA.mockReturnValue(true);

      const res = await skipMFAAndContinueWithNextUrl({ sessionId: "session-1" });

      expect(res).toEqual({ error: expect.any(String) });
      expect(zitadel.humanMFAInitSkipped).not.toHaveBeenCalled();
    });
  });

  describe("continueWithSession", () => {
    test("validates the session loaded from ZITADEL, not a session object from the request", async () => {
      sessionLib.getSessionValidity.mockResolvedValue({ valid: true });

      await continueWithSession({
        sessionId: "session-1",
        factors: { user: { id: "victim-user", loginName: "victim@example.com" } },
      } as any);

      expect(sessionLib.getSessionValidity).toHaveBeenCalledWith(expect.objectContaining({ session: authenticatedSession }));
      expect(client.completeFlowOrGetUrl).toHaveBeenCalledWith(
        expect.objectContaining({ loginName: "user@example.com" }),
        undefined,
      );
    });

    test("asks for a required password change after a recent second factor", async () => {
      sessionLib.getSessionValidity.mockResolvedValue({ valid: false, passwordChange: true });

      const res = (await continueWithSession({ sessionId: "session-1", requestId: "oidc_123" } as any)) as {
        redirect: string;
      };

      expect(res.redirect).toMatch(/^\/password\/change\?/);
      expect(new URLSearchParams(res.redirect.split("?")[1]).get("requestId")).toBe("oidc_123");
      expect(client.completeFlowOrGetUrl).not.toHaveBeenCalled();
    });

    test("sends a required password change with an old second factor to sign in again", async () => {
      sessionLib.getSessionValidity.mockResolvedValue({ valid: false, passwordChange: false });
      const loginname = await import("@/lib/actions/loginname");
      vi.mocked(loginname.sendLoginname).mockResolvedValue({ redirect: "/password?loginName=user%40example.com" } as any);

      const res = await continueWithSession({ sessionId: "session-1", requestId: "oidc_123" } as any);

      expect(res).toEqual({ redirect: "/password?loginName=user%40example.com" });
      expect(client.completeFlowOrGetUrl).not.toHaveBeenCalled();
    });

    test("rejects a session id that is not in the caller's cookie", async () => {
      cookies.getSessionCookieById.mockResolvedValue(undefined);

      const res = await continueWithSession({ sessionId: "victim-session" });

      expect(res).toEqual({ error: "couldNotContinueSession" });
      expect(sessionLib.getSessionValidity).not.toHaveBeenCalled();
    });
  });

  describe("updateOrCreateSession", () => {
    test("takes the lifetime from the user's login policy and drops primary checks", async () => {
      zitadel.getLoginSettings.mockResolvedValue({ secondFactorCheckLifetime: { seconds: BigInt(300), nanos: 0 } });
      cookieHelpers.setSessionAndUpdateCookie.mockResolvedValue(authenticatedSession);

      await updateOrCreateSession({
        sessionId: "session-1",
        organization: "org-with-a-longer-lifetime",
        checks: { password: { password: "guess" }, otpEmail: { code: "123456" } },
        lifetime: { seconds: BigInt(10 * 365 * 24 * 60 * 60), nanos: 0 },
      } as any);

      expect(zitadel.getLoginSettings).toHaveBeenCalledWith(expect.objectContaining({ organization: "org-1" }));

      const [command] = cookieHelpers.setSessionAndUpdateCookie.mock.calls[0];
      expect(command.lifetime).toEqual({ seconds: BigInt(300), nanos: 0 });
      expect(command.checks).toEqual(expect.objectContaining({ otpEmail: { code: "123456" } }));
      expect(command.checks.password).toBeUndefined();
    });

    test("gives a TOTP check the second factor lifetime", async () => {
      zitadel.getLoginSettings.mockResolvedValue({
        secondFactorCheckLifetime: { seconds: BigInt(300), nanos: 0 },
        multiFactorCheckLifetime: { seconds: BigInt(600), nanos: 0 },
      });
      cookieHelpers.setSessionAndUpdateCookie.mockResolvedValue(authenticatedSession);

      await updateOrCreateSession({ sessionId: "session-1", checks: { totp: { code: "123456" } } } as any);

      const [command] = cookieHelpers.setSessionAndUpdateCookie.mock.calls[0];
      expect(command.lifetime).toEqual({ seconds: BigInt(300), nanos: 0 });
    });

    test("builds the OTP email link and the WebAuthN domain from the request host", async () => {
      vi.stubEnv("NEXT_PUBLIC_BASE_PATH", "/ui/v2/login");
      cookieHelpers.setSessionAndUpdateCookie.mockResolvedValue(authenticatedSession);

      await updateOrCreateSession({
        sessionId: "session-1",
        requestId: "oidc_123&evil=1",
        challenges: {
          otpEmail: { deliveryType: { case: "sendCode", value: { urlTemplate: "https://evil.example/?code={{.Code}}" } } },
          webAuthN: { domain: "evil.example", userVerificationRequirement: 1 },
        },
      } as any);

      const [command] = cookieHelpers.setSessionAndUpdateCookie.mock.calls[0];
      expect(command.challenges.otpEmail.deliveryType).toEqual({
        case: "sendCode",
        value: {
          urlTemplate:
            "https://test.com/ui/v2/login/otp/email?code={{.Code}}&userId={{.UserID}}&sessionId={{.SessionID}}&requestId=oidc_123%26evil%3D1&mailId=MAIL-ID-12ch",
        },
      });
      expect(command.challenges.webAuthN).toEqual({ domain: "test.com", userVerificationRequirement: 1 });
    });

    test("keeps the OTP email link within the 200 characters the API accepts for a link template", async () => {
      const host = await import("@/lib/server/host");
      vi.mocked(host.getPublicHostWithProtocol).mockReturnValueOnce("https://login.customer-company.example.com");
      vi.stubEnv("NEXT_PUBLIC_BASE_PATH", "/ui/v2/login");
      cookieHelpers.setSessionAndUpdateCookie.mockResolvedValue(authenticatedSession);

      await updateOrCreateSession({
        sessionId: "session-1",
        requestId: "oidc_V2_329474821345098765",
        challenges: { otpEmail: {} },
      } as any);

      const [command] = cookieHelpers.setSessionAndUpdateCookie.mock.calls[0];
      const { urlTemplate } = command.challenges.otpEmail.deliveryType.value;
      expect(urlTemplate).toContain("https://login.customer-company.example.com/ui/v2/login/otp/email?");
      expect(urlTemplate).toContain("&requestId=oidc_V2_329474821345098765&mailId=MAIL-ID-12ch");
      expect(urlTemplate.length).toBeLessThanOrEqual(200);
    });

    describe("no session from a login name while enumeration protection applies", () => {
      const passkeyStart = {
        loginName: "victim@example.com",
        challenges: { webAuthN: { domain: "test.com", userVerificationRequirement: 1 } },
      };
      const settings = (protectedOrgs: (string | undefined)[]) =>
        zitadel.getLoginSettings.mockImplementation(async ({ organization }: { organization?: string }) => ({
          ignoreUnknownUsernames: protectedOrgs.includes(organization),
        }));

      beforeEach(() => {
        cookies.getSessionCookieByLoginName.mockResolvedValue(undefined);
        sessionLib.reportMissingSessionCookie.mockResolvedValue("session_entry_not_found");
        cookieHelpers.createSessionAndUpdateCookie.mockResolvedValue({ sessionCookie: cookie });
        cookieHelpers.setSessionAndUpdateCookie.mockResolvedValue(authenticatedSession);
      });

      test("with the setting on for the given organization", async () => {
        settings(["org-1"]);

        const result = await updateOrCreateSession({ ...passkeyStart, organization: "org-1" } as any);

        expect(result).toEqual({ error: "sessionResolution.entryNotFound", sessionLost: true });
        expect(cookieHelpers.createSessionAndUpdateCookie).not.toHaveBeenCalled();
      });

      // the user is searched over all organizations: an organization with the setting off must not lift the protection
      test("with the setting on for the instance, whatever organization the caller sends", async () => {
        settings([undefined]);

        const result = await updateOrCreateSession({ ...passkeyStart, organization: "org-with-the-setting-off" } as any);

        expect(result).toEqual({ error: "sessionResolution.entryNotFound", sessionLost: true });
        expect(cookieHelpers.createSessionAndUpdateCookie).not.toHaveBeenCalled();
      });

      test("still creates the session when the setting is off for both", async () => {
        settings([]);

        await updateOrCreateSession({ ...passkeyStart, organization: "org-1" } as any);

        expect(cookieHelpers.createSessionAndUpdateCookie).toHaveBeenCalledTimes(1);
      });
    });

    test("replaces a failed session for the user of the cookie, not for a login name from the request", async () => {
      cookieHelpers.setSessionAndUpdateCookie.mockRejectedValue(new Error("session terminated"));
      sessionLib.resolveSession.mockResolvedValue({ reason: "server_session_not_found" });
      zitadel.listUsers.mockResolvedValue({ details: { totalResult: BigInt(1) }, result: [{ userId: "user-1" }] });
      cookieHelpers.createSessionAndUpdateCookie.mockResolvedValue({ session: authenticatedSession });

      await updateOrCreateSession({ sessionId: "session-1", loginName: "victim@example.com" } as any);

      expect(zitadel.listUsers).toHaveBeenCalledWith(
        expect.objectContaining({ loginName: "user@example.com", organizationId: "org-1" }),
      );
    });

    test("binds the challenges of a new session to the request host too", async () => {
      vi.stubEnv("NEXT_PUBLIC_BASE_PATH", "/ui/v2/login");
      cookies.getSessionCookieByLoginName.mockResolvedValue(undefined);
      cookieHelpers.createSessionAndUpdateCookie.mockResolvedValue({ sessionCookie: cookie });
      cookieHelpers.setSessionAndUpdateCookie.mockResolvedValue(authenticatedSession);

      // only a step that starts a login (passkey) creates a session
      await updateOrCreateSession({
        loginName: "victim@example.com",
        challenges: { webAuthN: { domain: "evil.example", userVerificationRequirement: 1 } },
      } as any);

      // the challenges are only requested once, on the update of the new session
      const [createCommand] = cookieHelpers.createSessionAndUpdateCookie.mock.calls[0];
      expect(createCommand).not.toHaveProperty("challenges");
      const [setCommand] = cookieHelpers.setSessionAndUpdateCookie.mock.calls[0];
      expect(setCommand.challenges.webAuthN).toEqual({ domain: "test.com", userVerificationRequirement: 1 });
    });

    test("does not create a session to send an OTP email to a login name without a cookie entry", async () => {
      cookies.getSessionCookieByLoginName.mockResolvedValue(undefined);
      sessionLib.reportMissingSessionCookie.mockResolvedValue("session_entry_not_found");

      const res = await updateOrCreateSession({
        loginName: "victim@example.com",
        challenges: {
          otpEmail: { deliveryType: { case: "sendCode", value: { urlTemplate: "https://evil.example/?code={{.Code}}" } } },
        },
      } as any);

      expect(res).toEqual({ error: "sessionResolution.entryNotFound", sessionLost: true });
      expect(cookieHelpers.createSessionAndUpdateCookie).not.toHaveBeenCalled();
      expect(cookieHelpers.setSessionAndUpdateCookie).not.toHaveBeenCalled();
    });
  });
});

describe("updateOrCreateSession OTP SMS resend cooldown", () => {
  let getSessionCookieById: any;
  let createSessionAndUpdateCookie: any;
  let setSessionAndUpdateCookie: any;
  let resolveSession: any;

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);

    const zitadel = vi.mocked(await import("@/lib/server/zitadel"));
    const cookies = vi.mocked(await import("@/lib/server/cookies"));
    const cookieHelpers = vi.mocked(await import("@/lib/server/session-cookie"));
    const sessionLib = vi.mocked(await import("@/lib/server/session"));
    resolveSession = sessionLib.resolveSession;
    resolveSession.mockResolvedValue({
      session: { id: "session-1", factors: { user: { id: "user-1" }, password: { verifiedAt: { seconds: BigInt(1) } } } },
    } as any);
    getSessionCookieById = cookies.getSessionCookieById;
    createSessionAndUpdateCookie = cookieHelpers.createSessionAndUpdateCookie;
    setSessionAndUpdateCookie = cookieHelpers.setSessionAndUpdateCookie;

    zitadel.getLoginSettings.mockResolvedValue({ secondFactorCheckLifetime: { seconds: BigInt(60) } } as any);
    setSessionAndUpdateCookie.mockResolvedValue({ id: "session-1", factors: {} });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test("refuses another OTP SMS within the cooldown without calling the API", async () => {
    getSessionCookieById.mockResolvedValue({ ...cookie, otpSmsSentTs: `${1_000_000 - 10_000}` });

    const res = await updateOrCreateSession({ sessionId: "session-1", challenges: { otpSms: {} } as any });

    expect(res).toEqual({ retryAfterSeconds: 20 });
    expect(resolveSession).not.toHaveBeenCalled();
    expect(setSessionAndUpdateCookie).not.toHaveBeenCalled();
  });

  test("sends the OTP SMS once the cooldown has passed and returns the next cooldown", async () => {
    getSessionCookieById.mockResolvedValue({ ...cookie, otpSmsSentTs: `${1_000_000 - 30_000}` });

    const res = await updateOrCreateSession({ sessionId: "session-1", challenges: { otpSms: {} } as any });

    expect(setSessionAndUpdateCookie).toHaveBeenCalledTimes(1);
    expect(res).toEqual(expect.objectContaining({ sessionId: "session-1", retryAfterSeconds: 30 }));
  });

  // A code is only ever requested on the session the cookie holds: without a cookie entry no session
  // is created for it, so there is no path that could request the code twice.
  test("does not create a session to request an OTP SMS for a login name without a cookie entry", async () => {
    const cookies = vi.mocked(await import("@/lib/server/cookies"));
    const sessionLib = vi.mocked(await import("@/lib/server/session"));
    cookies.getSessionCookieByLoginName.mockResolvedValue(undefined);
    sessionLib.reportMissingSessionCookie.mockResolvedValue("session_entry_not_found");

    const res = await updateOrCreateSession({ loginName: "user@example.com", challenges: { otpSms: {} } as any });

    expect(res).toEqual({ error: "sessionResolution.entryNotFound", sessionLost: true });
    expect(createSessionAndUpdateCookie).not.toHaveBeenCalled();
    expect(setSessionAndUpdateCookie).not.toHaveBeenCalled();
  });

  test("does not send a second OTP SMS on a new session when the update failed after the code was sent", async () => {
    getSessionCookieById.mockResolvedValue(cookie);
    setSessionAndUpdateCookie.mockRejectedValue(new SessionUpdatedError(new Error("could not get session")));

    await expect(updateOrCreateSession({ sessionId: "session-1", challenges: { otpSms: {} } as any })).rejects.toThrow(
      SessionUpdatedError,
    );

    expect(createSessionAndUpdateCookie).not.toHaveBeenCalled();
  });

  test("refuses another OTP e-mail within the cooldown without calling the API", async () => {
    getSessionCookieById.mockResolvedValue({ ...cookie, otpEmailSentTs: `${1_000_000 - 10_000}` });

    const res = await updateOrCreateSession({ sessionId: "session-1", challenges: { otpEmail: {} } as any });

    expect(res).toEqual({ retryAfterSeconds: 20 });
    expect(setSessionAndUpdateCookie).not.toHaveBeenCalled();
  });

  test("sends the OTP e-mail once the cooldown has passed and returns the next cooldown", async () => {
    getSessionCookieById.mockResolvedValue({ ...cookie, otpEmailSentTs: `${1_000_000 - 30_000}` });

    const res = await updateOrCreateSession({ sessionId: "session-1", challenges: { otpEmail: {} } as any });

    expect(setSessionAndUpdateCookie).toHaveBeenCalledTimes(1);
    expect(res).toEqual(expect.objectContaining({ sessionId: "session-1", retryAfterSeconds: 30 }));
  });

  test("keeps the e-mail and SMS cooldowns apart", async () => {
    getSessionCookieById.mockResolvedValue({ ...cookie, otpSmsSentTs: `${1_000_000}` });

    const res = await updateOrCreateSession({ sessionId: "session-1", challenges: { otpEmail: {} } as any });

    expect(setSessionAndUpdateCookie).toHaveBeenCalledTimes(1);
    expect(res).toEqual(expect.objectContaining({ sessionId: "session-1", retryAfterSeconds: 30 }));
  });

  test("does not apply the cooldown to code checks", async () => {
    getSessionCookieById.mockResolvedValue({ ...cookie, otpSmsSentTs: `${1_000_000}` });

    const res = await updateOrCreateSession({ sessionId: "session-1", checks: { otpSms: { code: "123456" } } as any });

    expect(setSessionAndUpdateCookie).toHaveBeenCalledTimes(1);
    expect(res).toEqual(expect.objectContaining({ sessionId: "session-1", retryAfterSeconds: undefined }));
  });
});

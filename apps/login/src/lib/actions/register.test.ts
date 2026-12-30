import { registerUser, registerUserAndLinkToIDP } from "@/lib/actions/register";
import { beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("@/lib/server/zitadel", () => ({
  addHumanUser: vi.fn(),
  addIDPLink: vi.fn(),
  getLoginSettings: vi.fn(),
  getUserByID: vi.fn(),
  listAuthenticationMethodTypes: vi.fn(),
  retrieveIDPIntent: vi.fn(),
}));

vi.mock("@/lib/server/session-cookie", () => ({
  createSessionAndUpdateCookie: vi.fn(),
  createSessionForIdpAndUpdateCookie: vi.fn(),
}));

vi.mock("@/lib/actions/flow", () => ({
  completeFlowOrGetUrl: vi.fn(),
}));

vi.mock("@/lib/server/service-url", () => ({
  getServiceConfig: vi.fn(() => ({ serviceConfig: { baseUrl: "https://example.com" } })),
}));

vi.mock("@/lib/server/verification-check", () => ({
  setUserVerificationCheckCookie: vi.fn(),
}));

vi.mock("@/lib/server/verify-helper", () => ({
  checkEmailVerification: vi.fn(),
  checkMFAFactors: vi.fn(),
}));

vi.mock("@/lib/server/registration-state", () => ({
  deleteRegistrationState: vi.fn(),
  getRegistrationState: vi.fn(),
  setRegistrationState: vi.fn(),
}));

vi.mock("next-intl/server", () => ({
  getTranslations: vi.fn(async () => (key: string) => key),
}));

// The registration must come from the browser that started the IdP flow.
vi.mock("@/lib/server/fingerprint", () => ({
  getBindingIdCookie: vi.fn(async () => ({ value: "binding-id" })),
}));

vi.mock("@/lib/server/idp-flow-proof", () => ({
  isIdpFlowProofValid: vi.fn(() => true),
}));

vi.mock("next/headers", () => ({
  headers: vi.fn(() => new Headers()),
}));

const command = {
  email: "new@example.com",
  firstName: "New",
  lastName: "User",
  organization: "org-1",
  idpIntent: { idpIntentId: "intent-1", idpIntentToken: "intent-token-1" },
  idpUserName: "typed-name",
};

const registrationState = {
  email: "cookie@example.com",
  firstName: "Cookie",
  lastName: "User",
  organization: "cookie-org",
  requestId: "cookie-request",
};

const session = {
  id: "session-1",
  factors: {
    user: {
      id: "new-user",
      loginName: "cookie@example.com",
      organizationId: "cookie-org",
    },
  },
};

describe("registerUser", () => {
  let zitadel: any;
  let sessionHelpers: any;
  let registrationHelpers: any;
  let flow: any;
  let verification: any;
  let verifyHelpers: any;

  beforeEach(async () => {
    vi.clearAllMocks();

    zitadel = vi.mocked(await import("@/lib/server/zitadel"));
    sessionHelpers = vi.mocked(await import("@/lib/server/session-cookie"));
    registrationHelpers = vi.mocked(await import("@/lib/server/registration-state"));
    flow = vi.mocked(await import("@/lib/actions/flow"));
    verification = vi.mocked(await import("@/lib/server/verification-check"));
    verifyHelpers = vi.mocked(await import("@/lib/server/verify-helper"));

    zitadel.getLoginSettings.mockResolvedValue({
      allowRegister: true,
      allowLocalAuthentication: true,
    });

    zitadel.addHumanUser.mockResolvedValue({ userId: "new-user" });

    zitadel.getUserByID.mockResolvedValue({
      user: {
        type: {
          case: "human",
          value: {},
        },
      },
    });

    sessionHelpers.createSessionAndUpdateCookie.mockResolvedValue({ session });

    registrationHelpers.getRegistrationState.mockResolvedValue(registrationState);
    registrationHelpers.deleteRegistrationState.mockResolvedValue(undefined);

    verifyHelpers.checkEmailVerification.mockResolvedValue(undefined);

    flow.completeFlowOrGetUrl.mockResolvedValue({ redirect: "/welcome" });
    verification.setUserVerificationCheckCookie.mockResolvedValue(undefined);
  });

  test("registers using personal information from the encrypted cookie", async () => {
    const result = await registerUser({
      password: "StrongPassword123!",
    });

    expect(registrationHelpers.getRegistrationState).toHaveBeenCalled();

    expect(zitadel.getLoginSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        organization: "cookie-org",
      }),
    );

    expect(zitadel.addHumanUser).toHaveBeenCalledWith(
      expect.objectContaining({
        email: "cookie@example.com",
        firstName: "Cookie",
        lastName: "User",
        organization: "cookie-org",
        password: "StrongPassword123!",
      }),
    );

    expect(registrationHelpers.deleteRegistrationState).toHaveBeenCalledOnce();

    expect(sessionHelpers.createSessionAndUpdateCookie).toHaveBeenCalledWith(
      expect.objectContaining({
        requestId: "cookie-request",
      }),
    );

    expect(result).toEqual({ redirect: "/welcome" });
  });

  test("rejects password registration when registration state is missing", async () => {
    registrationHelpers.getRegistrationState.mockResolvedValue(undefined);

    const result = await registerUser({
      password: "StrongPassword123!",
    });

    expect(result).toEqual({ error: "errors.couldNotRegisterUser" });
    expect(zitadel.addHumanUser).not.toHaveBeenCalled();
    expect(sessionHelpers.createSessionAndUpdateCookie).not.toHaveBeenCalled();
  });

  test("does not trust client-supplied personal information for password registration", async () => {
    const maliciousCommand = {
      password: "StrongPassword123!",
      email: "attacker@example.com",
      firstName: "Attacker",
      lastName: "Injected",
      organization: "attacker-org",
      requestId: "attacker-request",
    };

    await registerUser(maliciousCommand as any);

    expect(zitadel.addHumanUser).toHaveBeenCalledWith(
      expect.objectContaining({
        email: "cookie@example.com",
        firstName: "Cookie",
        lastName: "User",
        organization: "cookie-org",
      }),
    );

    expect(zitadel.addHumanUser).not.toHaveBeenCalledWith(
      expect.objectContaining({
        email: "attacker@example.com",
      }),
    );
  });

  test("clears stale registration state during passwordless passkey registration", async () => {
    const result = await registerUser({
      email: "passkey@example.com",
      firstName: "Passkey",
      lastName: "User",
      organization: "org-1",
    });

    expect(zitadel.addHumanUser).toHaveBeenCalledWith(
      expect.objectContaining({
        email: "passkey@example.com",
        firstName: "Passkey",
        lastName: "User",
        organization: "org-1",
        password: undefined,
      }),
    );

    expect(registrationHelpers.getRegistrationState).not.toHaveBeenCalled();
    expect(registrationHelpers.deleteRegistrationState).toHaveBeenCalledOnce();

    expect(verification.setUserVerificationCheckCookie).toHaveBeenCalledWith("new-user");

    expect(result).toEqual({
      redirect: expect.stringContaining("/passkey/set?"),
    });
  });
});

describe("registerUserAndLinkToIDP", () => {
  let zitadel: any;
  let cookieHelpers: any;

  beforeEach(async () => {
    vi.clearAllMocks();

    zitadel = vi.mocked(await import("@/lib/server/zitadel"));
    cookieHelpers = vi.mocked(await import("@/lib/server/session-cookie"));

    zitadel.getLoginSettings.mockResolvedValue({ allowRegister: true });
    zitadel.addHumanUser.mockResolvedValue({ userId: "new-user" });
    zitadel.addIDPLink.mockResolvedValue({});
    cookieHelpers.createSessionForIdpAndUpdateCookie.mockResolvedValue(undefined);
  });

  test("links the external identity from the intent, not identity fields from the request", async () => {
    zitadel.retrieveIDPIntent.mockResolvedValue({
      idpInformation: {
        idpId: "idp-from-intent",
        userId: "external-user-from-intent",
        userName: "intent-name",
      },
    });

    await registerUserAndLinkToIDP({
      ...command,
      idpId: "victim-idp",
      idpUserId: "victim-external-user",
    } as any);

    expect(zitadel.retrieveIDPIntent).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "intent-1",
        token: "intent-token-1",
      }),
    );

    expect(zitadel.addIDPLink).toHaveBeenCalledWith(
      expect.objectContaining({
        idp: {
          id: "idp-from-intent",
          userId: "external-user-from-intent",
          userName: "intent-name",
        },
        userId: "new-user",
      }),
    );
  });

  test("uses the typed user name only when the IDP provided none", async () => {
    zitadel.retrieveIDPIntent.mockResolvedValue({
      idpInformation: {
        idpId: "idp-1",
        userId: "external-user",
        userName: "",
      },
    });

    await registerUserAndLinkToIDP(command);

    expect(zitadel.addIDPLink).toHaveBeenCalledWith(
      expect.objectContaining({
        idp: {
          id: "idp-1",
          userId: "external-user",
          userName: "typed-name",
        },
      }),
    );
  });

  test("creates no user when the intent can't be retrieved", async () => {
    zitadel.retrieveIDPIntent.mockRejectedValue(new Error("invalid intent token"));

    const result = await registerUserAndLinkToIDP(command);

    expect(result).toEqual({ error: "errors.couldNotLinkIDP" });
    expect(zitadel.addHumanUser).not.toHaveBeenCalled();
    expect(zitadel.addIDPLink).not.toHaveBeenCalled();
  });
});

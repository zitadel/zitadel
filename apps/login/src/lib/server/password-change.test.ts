import { hasRecentlyPassedRequiredSecondFactor } from "@/lib/server/mfa-helper";
import { isPasswordChangeRequired, loadPasswordChangeState, passwordChangeRedirect } from "@/lib/server/password-change";
import { AuthenticationMethodType } from "@zitadel/proto/zitadel/user/v2/user_service_pb";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/server/cookies", () => ({
  getSessionCookieById: vi.fn(),
  getSessionCookieByLoginName: vi.fn(),
}));

vi.mock("next-intl/server", () => ({
  getTranslations: vi.fn(() => (key: string) => key),
}));

vi.mock("@/lib/server/zitadel", () => ({
  getSession: vi.fn(),
  getUserByID: vi.fn(),
  getPasswordExpirySettings: vi.fn(),
}));

const serviceConfig = { baseUrl: "https://api.example.com" } as any;

function timestamp(offsetMs = 0): any {
  return { seconds: BigInt(Math.floor((Date.now() + offsetMs) / 1000)), nanos: 0 };
}

const day = 24 * 60 * 60 * 1000;

describe("isPasswordChangeRequired", () => {
  it("is required when the password is marked as change-required", () => {
    expect(isPasswordChangeRequired(undefined, { passwordChangeRequired: true } as any)).toBe(true);
  });

  it("is required when the password is older than the maximum age", () => {
    expect(
      isPasswordChangeRequired({ maxAgeDays: BigInt(30) } as any, { passwordChanged: timestamp(-31 * day) } as any),
    ).toBe(true);
  });

  it("is not required for a password within the maximum age", () => {
    expect(
      isPasswordChangeRequired({ maxAgeDays: BigInt(30) } as any, { passwordChanged: timestamp(-29 * day) } as any),
    ).toBe(false);
  });

  it("is not required without a flag or a maximum age", () => {
    expect(isPasswordChangeRequired({} as any, { passwordChanged: timestamp(-365 * day) } as any)).toBe(false);
    expect(isPasswordChangeRequired(undefined, undefined)).toBe(false);
  });
});

describe("hasRecentlyPassedRequiredSecondFactor", () => {
  const hour = 60 * 60 * 1000;
  const settings = (overrides: any = {}) =>
    ({
      forceMfa: false,
      secondFactorCheckLifetime: { seconds: BigInt(18 * 60 * 60), nanos: 0 },
      multiFactorCheckLifetime: { seconds: BigInt(12 * 60 * 60), nanos: 0 },
      ...overrides,
    }) as any;
  const passwordOnly = { factors: { user: { id: "user123" }, password: { verifiedAt: timestamp() } } } as any;
  const withFactors = (factors: any) => ({ factors: { ...passwordOnly.factors, ...factors } }) as any;
  const totpAndSms = [AuthenticationMethodType.PASSWORD, AuthenticationMethodType.TOTP, AuthenticationMethodType.OTP_SMS];

  it("is false while a second factor of the user is not verified", () => {
    expect(hasRecentlyPassedRequiredSecondFactor(passwordOnly, settings(), totpAndSms)).toBe(false);
  });

  it("is true once one of the user's second factors is verified within the check lifetime", () => {
    const session = withFactors({ otpSms: { verifiedAt: timestamp(-hour) } });
    expect(hasRecentlyPassedRequiredSecondFactor(session, settings(), totpAndSms)).toBe(true);
  });

  it("is false when the second factor was verified before the check lifetime", () => {
    // for example a session left open on an unattended device
    const session = withFactors({ otpSms: { verifiedAt: timestamp(-19 * hour) } });
    expect(hasRecentlyPassedRequiredSecondFactor(session, settings(), totpAndSms)).toBe(false);
  });

  it("counts an unset check lifetime as 24 hours, the default the login stores checks with", () => {
    const unset = settings({ secondFactorCheckLifetime: undefined });
    const zero = settings({ secondFactorCheckLifetime: { seconds: BigInt(0), nanos: 0 } });
    const recent = withFactors({ totp: { verifiedAt: timestamp(-23 * hour) } });
    const old = withFactors({ totp: { verifiedAt: timestamp(-25 * hour) } });

    expect(hasRecentlyPassedRequiredSecondFactor(recent, unset, totpAndSms)).toBe(true);
    expect(hasRecentlyPassedRequiredSecondFactor(recent, zero, totpAndSms)).toBe(true);
    expect(hasRecentlyPassedRequiredSecondFactor(old, unset, totpAndSms)).toBe(false);
  });

  it("does not accept a verified factor the user does not have", () => {
    const session = withFactors({ otpEmail: { verifiedAt: timestamp() } });
    expect(hasRecentlyPassedRequiredSecondFactor(session, settings(), totpAndSms)).toBe(false);
  });

  it("is false when the login policy forces MFA and none is verified", () => {
    expect(
      hasRecentlyPassedRequiredSecondFactor(passwordOnly, settings({ forceMfa: true }), [AuthenticationMethodType.PASSWORD]),
    ).toBe(false);
  });

  it("is true when the login policy forces MFA and one was recently verified", () => {
    const session = withFactors({ otpEmail: { verifiedAt: timestamp() } });
    expect(
      hasRecentlyPassedRequiredSecondFactor(session, settings({ forceMfa: true }), [AuthenticationMethodType.PASSWORD]),
    ).toBe(true);
  });

  it("is true for a user without second factors when MFA is not forced", () => {
    expect(hasRecentlyPassedRequiredSecondFactor(passwordOnly, settings(), [AuthenticationMethodType.PASSWORD])).toBe(true);
  });

  it("is true after a recent user-verified passkey", () => {
    const session = {
      factors: { user: { id: "user123" }, webAuthN: { verifiedAt: timestamp(), userVerified: true } },
    } as any;
    expect(
      hasRecentlyPassedRequiredSecondFactor(session, settings({ forceMfa: true }), [
        AuthenticationMethodType.PASSKEY,
        AuthenticationMethodType.TOTP,
      ]),
    ).toBe(true);
  });

  it("is false after a passkey verified before the multi-factor check lifetime", () => {
    const session = {
      factors: { user: { id: "user123" }, webAuthN: { verifiedAt: timestamp(-13 * hour), userVerified: true } },
    } as any;
    expect(
      hasRecentlyPassedRequiredSecondFactor(session, settings({ forceMfa: true }), [
        AuthenticationMethodType.PASSKEY,
        AuthenticationMethodType.TOTP,
      ]),
    ).toBe(false);
  });
});

describe("passwordChangeRedirect", () => {
  const session = {
    factors: { user: { id: "user123", loginName: "user@example.com", organizationId: "org123" } },
  } as any;

  it("keeps the login name, the user's organization and the request", () => {
    const { redirect } = passwordChangeRedirect(session, undefined, "oidc_123");

    expect(redirect).toMatch(/^\/password\/change\?/);
    const params = new URLSearchParams(redirect.split("?")[1]);
    expect(params.get("loginName")).toBe("user@example.com");
    expect(params.get("organization")).toBe("org123");
    expect(params.get("requestId")).toBe("oidc_123");
  });

  it("leaves out the request when there is none", () => {
    const params = new URLSearchParams(passwordChangeRedirect(session).redirect.split("?")[1]);
    expect(params.get("requestId")).toBeNull();
  });
});

describe("loadPasswordChangeState", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    const { getUserByID, getPasswordExpirySettings } = await import("@/lib/server/zitadel");
    vi.mocked(getUserByID).mockResolvedValue({
      user: { userId: "user123", type: { case: "human", value: { passwordChangeRequired: false } } },
    } as any);
    vi.mocked(getPasswordExpirySettings).mockResolvedValue({} as any);
  });

  it("does not load a user the caller already loaded", async () => {
    const { getUserByID } = await import("@/lib/server/zitadel");
    const user = { userId: "user123", type: { case: "human", value: { passwordChangeRequired: true } } } as any;

    const state = await loadPasswordChangeState({ serviceConfig, userId: "user123", user });

    expect(getUserByID).not.toHaveBeenCalled();
    expect(state).toEqual({ required: true, user });
  });

  it("loads the user when the one passed is another user", async () => {
    const { getUserByID } = await import("@/lib/server/zitadel");
    const other = { userId: "other", type: { case: "human", value: { passwordChangeRequired: true } } } as any;

    const state = await loadPasswordChangeState({ serviceConfig, userId: "user123", user: other });

    expect(getUserByID).toHaveBeenCalledWith({ serviceConfig, userId: "user123" });
    expect(state.required).toBe(false);
    expect(state.user?.userId).toBe("user123");
  });
});

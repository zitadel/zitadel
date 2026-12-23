import { checkMFAFactors } from "@/lib/server/mfa-helper";
import { getUserByID } from "@/lib/server/zitadel";
import { SecondFactorType } from "@zitadel/proto/zitadel/settings/v2/login_settings_pb";
import { AuthenticationMethodType } from "@zitadel/proto/zitadel/user/v2/user_service_pb";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@zitadel/client", () => ({
  timestampDate: vi.fn((ts: any) => new Date(Number(ts.seconds) * 1000 + ts.nanos / 1000000)),
}));

vi.mock("@/lib/server/zitadel", () => ({
  getUserByID: vi.fn(),
}));

const serviceConfig: any = { baseUrl: "https://example.com" };

function createSession(overrides: any = {}): any {
  return {
    id: "session-123",
    factors: {
      user: {
        id: "user-123",
        loginName: "user@example.com",
        organizationId: "org-123",
      },
    },
    ...overrides,
  };
}

function createLoginSettings(overrides: any = {}): any {
  return {
    forceMfa: false,
    forceMfaLocalOnly: false,
    ...overrides,
  };
}

function timestampAgo(msAgo: number): any {
  return {
    seconds: BigInt(Math.floor((Date.now() - msAgo) / 1000)),
    nanos: 0,
  };
}

function mockHumanUser(mfaInitSkipped?: any) {
  vi.mocked(getUserByID).mockResolvedValue({
    user: {
      type: {
        case: "human",
        value: { mfaInitSkipped },
      },
    },
  } as any);
}

describe("checkMFAFactors MFA init skip", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("redirects to skippable MFA setup when MFA is not enforced and skip lifetime is set", async () => {
    mockHumanUser(undefined);
    const loginSettings = createLoginSettings({
      mfaInitSkipLifetime: { seconds: BigInt(72 * 3600), nanos: 0 },
      secondFactors: [SecondFactorType.OTP],
    });

    const result = await checkMFAFactors(serviceConfig, createSession(), loginSettings, []);

    expect(result?.redirect).toContain("/mfa/set?");
    expect(result?.redirect).toContain("force=false");
  });

  it("does not redirect when the user skipped MFA setup within the lifetime", async () => {
    mockHumanUser(timestampAgo(3600_000));
    const loginSettings = createLoginSettings({
      mfaInitSkipLifetime: { seconds: BigInt(72 * 3600), nanos: 0 },
      secondFactors: [SecondFactorType.OTP],
    });

    const result = await checkMFAFactors(serviceConfig, createSession(), loginSettings, []);

    expect(result).toBeUndefined();
  });

  it("does not redirect when mfaInitSkipLifetime is zero", async () => {
    const loginSettings = createLoginSettings({
      mfaInitSkipLifetime: { seconds: BigInt(0), nanos: 0 },
    });

    const result = await checkMFAFactors(serviceConfig, createSession(), loginSettings, []);

    expect(result).toBeUndefined();
    expect(getUserByID).not.toHaveBeenCalled();
  });

  it("does not redirect when the user has a passkey registered", async () => {
    mockHumanUser(undefined);
    const loginSettings = createLoginSettings({
      mfaInitSkipLifetime: { seconds: BigInt(72 * 3600), nanos: 0 },
      secondFactors: [SecondFactorType.OTP],
    });

    const result = await checkMFAFactors(serviceConfig, createSession(), loginSettings, [
      AuthenticationMethodType.PASSWORD,
      AuthenticationMethodType.PASSKEY,
    ]);

    expect(result).toBeUndefined();
    expect(getUserByID).not.toHaveBeenCalled();
  });

  it("does not redirect when the user lookup fails", async () => {
    vi.mocked(getUserByID).mockRejectedValue(new Error("upstream 503"));
    const loginSettings = createLoginSettings({
      mfaInitSkipLifetime: { seconds: BigInt(72 * 3600), nanos: 0 },
      secondFactors: [SecondFactorType.OTP],
    });

    const result = await checkMFAFactors(serviceConfig, createSession(), loginSettings, []);

    expect(result).toBeUndefined();
  });

  it("does not redirect when no second factors are allowed", async () => {
    mockHumanUser(undefined);
    const loginSettings = createLoginSettings({
      mfaInitSkipLifetime: { seconds: BigInt(72 * 3600), nanos: 0 },
      secondFactors: [],
    });

    const result = await checkMFAFactors(serviceConfig, createSession(), loginSettings, []);

    expect(result).toBeUndefined();
    expect(getUserByID).not.toHaveBeenCalled();
  });

  it("keeps the forced MFA setup redirect unchanged", async () => {
    const loginSettings = createLoginSettings({
      forceMfa: true,
      mfaInitSkipLifetime: { seconds: BigInt(72 * 3600), nanos: 0 },
    });

    const result = await checkMFAFactors(serviceConfig, createSession(), loginSettings, []);

    expect(result?.redirect).toContain("/mfa/set?");
    expect(result?.redirect).toContain("force=true");
    expect(getUserByID).not.toHaveBeenCalled();
  });
});

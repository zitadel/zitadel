import { sendLoginname } from "@/lib/actions/loginname";
import { reauthenticate } from "@/lib/server/reauthenticate";
import {
  getLoginSettings,
  getPasswordExpirySettings,
  getUserByID,
  listAuthenticationMethodTypes,
} from "@/lib/server/zitadel";
import { create, timestampFromDate } from "@zitadel/client";
import { SessionSchema } from "@zitadel/proto/zitadel/session/v2/session_pb";
import { AuthenticationMethodType } from "@zitadel/proto/zitadel/user/v2/user_service_pb";
import { beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("@/lib/actions/loginname", () => ({ sendLoginname: vi.fn() }));

vi.mock("@/lib/server/cookies", () => ({}));

vi.mock("@/lib/server/zitadel", () => ({
  getLoginSettings: vi.fn(),
  getPasswordExpirySettings: vi.fn(),
  getUserByID: vi.fn(),
  listAuthenticationMethodTypes: vi.fn(),
}));

const { PASSWORD, PASSKEY, IDP, TOTP, OTP_EMAIL, U2F } = AuthenticationMethodType;

const serviceConfig = { baseUrl: "https://example.com" };
const verified = { verifiedAt: timestampFromDate(new Date()) };
const inOneHour = new Date(Date.now() + 60 * 60 * 1000);
const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000);

function sessionWith(factors: Record<string, object>, expirationDate = inOneHour) {
  return create(SessionSchema, {
    id: "session-1",
    expirationDate: timestampFromDate(expirationDate),
    factors: { ...factors, user: { id: "user-1", loginName: "user@example.com", organizationId: "org-1" } },
  });
}

describe("reauthenticate", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(sendLoginname).mockResolvedValue({ redirect: "/passkey" });
    vi.mocked(getLoginSettings).mockResolvedValue({ forceMfa: true } as any);
    vi.mocked(getPasswordExpirySettings).mockResolvedValue(undefined as any);
    vi.mocked(getUserByID).mockResolvedValue({ user: { type: { case: "human", value: {} } } } as any);
  });

  const withMethods = (...authMethodTypes: AuthenticationMethodType[]) =>
    vi.mocked(listAuthenticationMethodTypes).mockResolvedValue({ authMethodTypes } as any);

  const params = "loginName=user%40example.com&requestId=oidc_123&organization=org-1";

  test.each([
    ["an identity provider", { intent: verified }, [IDP, PASSKEY, OTP_EMAIL], `/otp/email?${params}`],
    ["a password", { password: verified }, [PASSWORD, TOTP], `/otp/time-based?${params}`],
    ["a password, with several second factors", { password: verified }, [PASSWORD, TOTP, U2F], `/mfa?${params}`],
  ])("continues with the second factor after %s", async (_, factors, methods, redirect) => {
    withMethods(...methods);

    expect(await reauthenticate(serviceConfig, sessionWith(factors), "oidc_123")).toEqual({ redirect });
    // it would replace the session, and with it the verified first factor
    expect(sendLoginname).not.toHaveBeenCalled();
  });

  test("continues with the setup of an enforced second factor", async () => {
    withMethods(IDP);

    const result = await reauthenticate(serviceConfig, sessionWith({ intent: verified }), "oidc_123");

    expect(result).toEqual({ redirect: expect.stringMatching(/^\/mfa\/set\?.*force=true.*sessionId=session-1/) });
    expect(sendLoginname).not.toHaveBeenCalled();
  });

  test("asks for the second factor before a required password change", async () => {
    withMethods(PASSWORD, TOTP);
    vi.mocked(getUserByID).mockResolvedValue({
      user: { type: { case: "human", value: { passwordChangeRequired: true } } },
    } as any);

    expect(await reauthenticate(serviceConfig, sessionWith({ password: verified }), "oidc_123")).toEqual({
      redirect: `/otp/time-based?${params}`,
    });
    expect(await reauthenticate(serviceConfig, sessionWith({ password: verified, totp: verified }), "oidc_123")).toEqual({
      redirect: expect.stringMatching(/^\/password\/change\?/),
    });
  });

  test.each([
    ["has no verified first factor", sessionWith({}), [PASSWORD, TOTP]],
    ["is expired", sessionWith({ password: verified }, oneHourAgo), [PASSWORD, TOTP]],
    ["has a verified second factor", sessionWith({ intent: verified, totp: verified }), [IDP, TOTP]],
    ["has a second factor that was removed from the user", sessionWith({ intent: verified, totp: verified }), [IDP]],
    ["was signed in with a passkey", sessionWith({ webAuthN: { ...verified, userVerified: true } }), [PASSKEY, TOTP]],
  ])("starts again from the login name if the session %s", async (_, session, methods) => {
    withMethods(...methods);

    expect(await reauthenticate(serviceConfig, session, "oidc_123")).toEqual({ redirect: "/passkey" });
    expect(sendLoginname).toHaveBeenCalledWith({
      loginName: "user@example.com",
      organization: "org-1",
      requestId: "oidc_123",
    });
  });
});

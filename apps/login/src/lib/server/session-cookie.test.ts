import { create } from "@zitadel/client";
import { RequestChallengesSchema } from "@zitadel/proto/zitadel/session/v2/challenge_pb";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("next/headers", () => ({
  headers: vi.fn(),
}));

vi.mock("@/lib/server/service-url", () => ({
  getServiceConfig: vi.fn(),
}));

vi.mock("@/lib/server/zitadel", () => ({
  createSessionForUserIdAndIdpIntent: vi.fn(),
  createSessionFromChecksAndChallenges: vi.fn(),
  getSecuritySettings: vi.fn(),
  getSession: vi.fn(),
  setSession: vi.fn(),
}));

vi.mock("@/lib/server/cookies", () => ({
  addSessionToCookie: vi.fn(),
  updateSessionCookie: vi.fn(),
}));

import { SessionUpdatedError } from "@/lib/server/challenges";
import { addSessionToCookie, updateSessionCookie } from "@/lib/server/cookies";
import { getServiceConfig } from "@/lib/server/service-url";
import { createSessionAndUpdateCookie, setSessionAndUpdateCookie } from "@/lib/server/session-cookie";
import { createSessionFromChecksAndChallenges, getSecuritySettings, getSession, setSession } from "@/lib/server/zitadel";
import { headers } from "next/headers";

// A challenge request as an attacker-controlled browser could construct it: both OTP methods
// asking for the code to come back in the response instead of being sent to the user.
function returnCodeChallenges() {
  return create(RequestChallengesSchema, {
    otpSms: { returnCode: true },
    otpEmail: { deliveryType: { case: "returnCode", value: {} } },
  });
}

function expectSanitized(challenges: any) {
  expect(challenges.otpSms.returnCode).toBe(false);
  expect(challenges.otpEmail.deliveryType.case).toBe("sendCode");
}

describe("session challenge sanitization", () => {
  beforeEach(() => {
    vi.clearAllMocks();

    vi.mocked(headers).mockResolvedValue({} as any);
    vi.mocked(getServiceConfig).mockReturnValue({ serviceConfig: {} } as any);
    vi.mocked(getSecuritySettings).mockResolvedValue({ embeddedIframe: { enabled: false } } as any);
    vi.mocked(getSession).mockResolvedValue({
      session: {
        id: "sessionId",
        factors: { user: { loginName: "victim@example.com", organizationId: "orgId" } },
      },
    } as any);
    vi.mocked(addSessionToCookie).mockResolvedValue(undefined as any);
    vi.mocked(updateSessionCookie).mockResolvedValue(undefined as any);
  });

  test("createSessionAndUpdateCookie strips returnCode before calling the API", async () => {
    vi.mocked(createSessionFromChecksAndChallenges).mockResolvedValue({
      sessionId: "sessionId",
      sessionToken: "sessionToken",
    } as any);

    await createSessionAndUpdateCookie({
      checks: {} as any,
      requestId: undefined,
      challenges: returnCodeChallenges(),
    });

    expect(createSessionFromChecksAndChallenges).toHaveBeenCalledTimes(1);
    expectSanitized(vi.mocked(createSessionFromChecksAndChallenges).mock.calls[0][0].challenges);
  });

  test("setSessionAndUpdateCookie strips returnCode before calling the API", async () => {
    vi.mocked(setSession).mockResolvedValue({
      sessionToken: "sessionToken",
      details: {},
    } as any);

    await setSessionAndUpdateCookie({
      recentCookie: {
        id: "sessionId",
        token: "sessionToken",
        loginName: "victim@example.com",
        creationTs: "",
        expirationTs: "",
        changeTs: "",
      },
      challenges: returnCodeChallenges(),
      lifetime: {} as any,
    });

    expect(setSession).toHaveBeenCalledTimes(1);
    expectSanitized(vi.mocked(setSession).mock.calls[0][0].challenges);
  });
});

describe("OTP SMS resend cooldown timestamp", () => {
  const recentCookie = {
    id: "sessionId",
    token: "sessionToken",
    loginName: "user@example.com",
    creationTs: "",
    expirationTs: "",
    changeTs: "",
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);

    vi.mocked(headers).mockResolvedValue({} as any);
    vi.mocked(getServiceConfig).mockReturnValue({ serviceConfig: {} } as any);
    vi.mocked(getSecuritySettings).mockResolvedValue({ embeddedIframe: { enabled: false } } as any);
    vi.mocked(getSession).mockResolvedValue({
      session: { id: "sessionId", factors: { user: { loginName: "user@example.com", organizationId: "orgId" } } },
    } as any);
    vi.mocked(setSession).mockResolvedValue({ sessionToken: "sessionToken", details: {} } as any);
    vi.mocked(updateSessionCookie).mockResolvedValue(undefined as any);
    vi.mocked(addSessionToCookie).mockResolvedValue(undefined as any);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function writtenSessionCookie() {
    return vi.mocked(updateSessionCookie).mock.calls[0][0].session as any;
  }

  test("setSessionAndUpdateCookie records when an OTP SMS was requested", async () => {
    await setSessionAndUpdateCookie({
      recentCookie,
      challenges: create(RequestChallengesSchema, { otpSms: {} }),
      lifetime: {} as any,
    });

    expect(writtenSessionCookie().otpSmsSentTs).toBe("1000000");
  });

  test("setSessionAndUpdateCookie keeps the timestamp on updates without an OTP SMS challenge", async () => {
    await setSessionAndUpdateCookie({
      recentCookie: { ...recentCookie, otpSmsSentTs: "999000" },
      lifetime: {} as any,
    });

    expect(writtenSessionCookie().otpSmsSentTs).toBe("999000");
  });

  test("setSessionAndUpdateCookie does not add a timestamp when no OTP SMS was ever requested", async () => {
    await setSessionAndUpdateCookie({ recentCookie, lifetime: {} as any });

    expect(writtenSessionCookie()).not.toHaveProperty("otpSmsSentTs");
  });

  test("setSessionAndUpdateCookie records when an OTP e-mail was requested, without touching the SMS timestamp", async () => {
    await setSessionAndUpdateCookie({
      recentCookie: { ...recentCookie, otpSmsSentTs: "999000" },
      challenges: create(RequestChallengesSchema, { otpEmail: {} }),
      lifetime: {} as any,
    });

    expect(writtenSessionCookie().otpEmailSentTs).toBe("1000000");
    expect(writtenSessionCookie().otpSmsSentTs).toBe("999000");
  });

  test("setSessionAndUpdateCookie keeps the e-mail timestamp on updates without an OTP e-mail challenge", async () => {
    await setSessionAndUpdateCookie({
      recentCookie: { ...recentCookie, otpEmailSentTs: "999000" },
      lifetime: {} as any,
    });

    expect(writtenSessionCookie().otpEmailSentTs).toBe("999000");
    expect(writtenSessionCookie()).not.toHaveProperty("otpSmsSentTs");
  });

  test("setSessionAndUpdateCookie drops the e-mail timestamp once the e-mail code was verified", async () => {
    await setSessionAndUpdateCookie({
      recentCookie: { ...recentCookie, otpSmsSentTs: "998000", otpEmailSentTs: "999000" },
      checks: { otpEmail: { code: "123456" } } as any,
      lifetime: {} as any,
    });

    expect(writtenSessionCookie()).not.toHaveProperty("otpEmailSentTs");
    expect(writtenSessionCookie().otpSmsSentTs).toBe("998000");
  });

  test("setSessionAndUpdateCookie keeps the e-mail timestamp when the code check is rejected", async () => {
    vi.mocked(setSession).mockRejectedValue(new Error("invalid code"));

    await setSessionAndUpdateCookie({
      recentCookie: { ...recentCookie, otpEmailSentTs: "999000" },
      checks: { otpEmail: { code: "000000" } } as any,
      lifetime: {} as any,
    }).catch(() => undefined);

    expect(updateSessionCookie).not.toHaveBeenCalled();
  });

  test("setSessionAndUpdateCookie reports a failure after the session was updated as SessionUpdatedError", async () => {
    vi.mocked(getSession).mockRejectedValue(new Error("not found"));

    await expect(
      setSessionAndUpdateCookie({
        recentCookie,
        challenges: create(RequestChallengesSchema, { otpSms: {} }),
        lifetime: {} as any,
      }),
    ).rejects.toThrow(SessionUpdatedError);
  });

  test("createSessionAndUpdateCookie records when an OTP SMS was requested", async () => {
    vi.mocked(createSessionFromChecksAndChallenges).mockResolvedValue({
      sessionId: "sessionId",
      sessionToken: "sessionToken",
    } as any);

    await createSessionAndUpdateCookie({
      checks: {} as any,
      requestId: undefined,
      challenges: create(RequestChallengesSchema, { otpSms: {} }),
    });

    expect((vi.mocked(addSessionToCookie).mock.calls[0][0].session as any).otpSmsSentTs).toBe("1000000");
  });
});

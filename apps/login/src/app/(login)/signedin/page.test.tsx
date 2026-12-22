import { AppSuccessLink } from "@/components/app-success-link";
import { isValidElement, ReactNode } from "react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import Page from "./page";

vi.mock("@/lib/server/app-success-page", () => ({
  getAppRedirectUrl: vi.fn().mockResolvedValue(undefined),
}));

function findElement(node: ReactNode, type: unknown): any {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findElement(child, type);
      if (found) return found;
    }
    return undefined;
  }
  if (!isValidElement(node)) return undefined;
  if (node.type === type) return node;
  return findElement((node.props as { children?: ReactNode }).children, type);
}

const { redirect } = vi.hoisted(() => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT ${url}`);
  }),
}));

vi.mock("next/navigation", () => ({ redirect }));

vi.mock("@/lib/server/zitadel", () => ({
  getBrandingSettings: vi.fn(),
  getLoginSettings: vi.fn(),
  authorizeOrDenyDeviceAuthorization: vi.fn(),
}));

vi.mock("@/lib/actions/device", () => ({
  approveDeviceAuthorization: vi.fn(),
  denyDeviceAuthorization: vi.fn(),
  completeDeviceAuthorization: vi.fn(),
}));

vi.mock("@/lib/server/session", () => ({
  getSessionValidity: vi.fn(),
  loadMostRecentSession: vi.fn(),
  loadSessionById: vi.fn(),
}));

vi.mock("@/lib/server/next-url", () => ({
  resolveRedirectUri: vi.fn(),
}));

vi.mock("@/lib/server/service-url", () => ({
  getServiceConfig: vi.fn(() => ({ serviceConfig: { baseUrl: "https://example.com" } })),
}));

vi.mock("next-intl/server", () => ({
  getTranslations: vi.fn(async () => (key: string) => key),
}));

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));

vi.mock("next/headers", () => ({
  headers: vi.fn(() => new Headers()),
}));

const session = {
  id: "session-1",
  factors: { user: { id: "user-1", loginName: "user@example.com", displayName: "User", organizationId: "org-1" } },
};

describe("signedin page", () => {
  let authorizeOrDenyDeviceAuthorization: any;
  let completeDeviceAuthorization: any;

  beforeEach(async () => {
    vi.clearAllMocks();
    const zitadel = await import("@/lib/server/zitadel");
    const device = await import("@/lib/actions/device");
    const sessionLib = await import("@/lib/server/session");
    const client = await import("@/lib/server/next-url");

    authorizeOrDenyDeviceAuthorization = vi.mocked(zitadel.authorizeOrDenyDeviceAuthorization);
    completeDeviceAuthorization = vi.mocked((device as any).completeDeviceAuthorization);

    vi.mocked(zitadel.getBrandingSettings).mockResolvedValue({} as any);
    vi.mocked(zitadel.getLoginSettings).mockResolvedValue({} as any);
    vi.mocked(sessionLib.loadMostRecentSession).mockResolvedValue(session as any);
    vi.mocked(sessionLib.loadSessionById).mockResolvedValue(session as any);
    vi.mocked(client.resolveRedirectUri).mockResolvedValue("/signedin");
  });

  // Regression test for the device authorization consent bypass: rendering this page with an
  // ambient session cookie must never complete a device authorization grant.
  test("does not complete a device authorization when rendered with a device requestId", async () => {
    const result = await Page({ searchParams: Promise.resolve({ requestId: "device_ABCD-1234" }) });

    expect(result).toBeTruthy();
    expect(authorizeOrDenyDeviceAuthorization).not.toHaveBeenCalled();
    expect(completeDeviceAuthorization).not.toHaveBeenCalled();
  });

  test("does not complete a device authorization when a sessionId is given", async () => {
    const result = await Page({
      searchParams: Promise.resolve({ requestId: "device_ABCD-1234", sessionId: "session-1", organization: "org-1" }),
    });

    expect(result).toBeTruthy();
    expect(authorizeOrDenyDeviceAuthorization).not.toHaveBeenCalled();
    expect(completeDeviceAuthorization).not.toHaveBeenCalled();
  });

  test("renders the link to the app from the app redirect cookie", async () => {
    const appSuccess = await import("@/lib/server/app-success-page");
    const client = await import("@/lib/server/next-url");
    vi.mocked(appSuccess.getAppRedirectUrl).mockResolvedValueOnce("com.example.app://callback?code=abc");

    const result = await Page({
      searchParams: Promise.resolve({ requestId: "oidc_123", sessionId: "session-1", organization: "org-1" }),
    });

    expect(findElement(result, AppSuccessLink)?.props).toEqual({ url: "com.example.app://callback?code=abc" });
    expect(appSuccess.getAppRedirectUrl).toHaveBeenCalledWith({ requestId: "oidc_123", sessionId: "session-1" });
    expect(client.resolveRedirectUri).not.toHaveBeenCalled();
  });

  test("does not render an unsafe stored URL", async () => {
    const appSuccess = await import("@/lib/server/app-success-page");
    vi.mocked(appSuccess.getAppRedirectUrl).mockResolvedValueOnce("javascript:alert(1)");

    const result = await Page({
      searchParams: Promise.resolve({ requestId: "oidc_123", sessionId: "session-1" }),
    });

    expect(findElement(result, AppSuccessLink)).toBeUndefined();
  });

  test("keeps the regular page without a stored URL", async () => {
    const result = await Page({
      searchParams: Promise.resolve({ requestId: "oidc_123", sessionId: "session-1" }),
    });

    expect(findElement(result, AppSuccessLink)).toBeUndefined();
  });

  test("does not read the cookie without a session", async () => {
    const appSuccess = await import("@/lib/server/app-success-page");

    await Page({ searchParams: Promise.resolve({ requestId: "oidc_123" }) });

    expect(appSuccess.getAppRedirectUrl).not.toHaveBeenCalled();
  });

  describe("a login without a request that still owes a password change", () => {
    const passwordSession = {
      ...session,
      factors: { ...session.factors, password: { verifiedAt: { seconds: BigInt(1), nanos: 0 } } },
    };

    beforeEach(async () => {
      const sessionLib = await import("@/lib/server/session");
      vi.mocked(sessionLib.loadMostRecentSession).mockResolvedValue(passwordSession as any);
    });

    test("is sent to the password change after a recent second factor", async () => {
      const sessionLib = await import("@/lib/server/session");
      vi.mocked(sessionLib.getSessionValidity).mockResolvedValue({ valid: false, passwordChange: true });

      await expect(Page({ searchParams: Promise.resolve({ loginName: "user@example.com" }) })).rejects.toThrow(
        "NEXT_REDIRECT /password/change?",
      );
      expect(redirect).toHaveBeenCalledWith(expect.stringMatching(/^\/password\/change\?loginName=user%40example.com/));
    });

    test("signs in again when the second factor is old", async () => {
      const sessionLib = await import("@/lib/server/session");
      vi.mocked(sessionLib.getSessionValidity).mockResolvedValue({ valid: false, passwordChange: false });

      await expect(Page({ searchParams: Promise.resolve({ loginName: "user@example.com" }) })).rejects.toThrow(
        "NEXT_REDIRECT /password?",
      );
      expect(redirect).toHaveBeenCalledWith("/password?loginName=user%40example.com&organization=org-1");
    });

    test("is shown as signed in when no change is due", async () => {
      const sessionLib = await import("@/lib/server/session");
      vi.mocked(sessionLib.getSessionValidity).mockResolvedValue({ valid: true });

      const result = await Page({ searchParams: Promise.resolve({ loginName: "user@example.com" }) });

      expect(result).toBeTruthy();
      expect(redirect).not.toHaveBeenCalled();
    });

    test("is not checked for a login with a request, which is checked when it completes", async () => {
      const sessionLib = await import("@/lib/server/session");

      await Page({ searchParams: Promise.resolve({ requestId: "device_ABCD-1234" }) });

      expect(sessionLib.getSessionValidity).not.toHaveBeenCalled();
    });
  });
});

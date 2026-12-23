import { getDeviceAuthorizationRequest } from "@/lib/actions/oidc";
import { beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("@/lib/server/zitadel", () => ({
  getDeviceAuthorizationRequest: vi.fn(),
  listSessions: vi.fn(),
}));

vi.mock("@/lib/server/cookies", () => ({
  getAllSessions: vi.fn(),
}));

vi.mock("@/lib/server/session", () => ({
  isSessionValid: vi.fn(),
}));

vi.mock("@/lib/server/device-code-check", () => ({
  setDeviceCodeCheckCookie: vi.fn(),
}));

vi.mock("@/lib/server/service-url", () => ({
  getServiceConfig: vi.fn(() => ({ serviceConfig: { baseUrl: "https://example.com" } })),
}));

vi.mock("next/headers", () => ({
  headers: vi.fn(() => new Headers()),
}));

const deviceAuthorizationRequest = { id: "encrypted-device-code", appName: "TV", clientId: "client-1" };

describe("getDeviceAuthorizationRequest", () => {
  let zitadelGetDeviceAuthorizationRequest: any;
  let listSessions: any;
  let getAllSessions: any;
  let setDeviceCodeCheckCookie: any;
  let isSessionValid: any;

  beforeEach(async () => {
    vi.clearAllMocks();
    const zitadel = await import("@/lib/server/zitadel");
    const cookies = await import("@/lib/server/cookies");
    const deviceCodeCheck = await import("@/lib/server/device-code-check");
    const session = await import("@/lib/server/session");

    zitadelGetDeviceAuthorizationRequest = vi.mocked(zitadel.getDeviceAuthorizationRequest);
    listSessions = vi.mocked(zitadel.listSessions);
    getAllSessions = vi.mocked(cookies.getAllSessions);
    setDeviceCodeCheckCookie = vi.mocked(deviceCodeCheck.setDeviceCodeCheckCookie);

    isSessionValid = vi.mocked(session.isSessionValid);

    zitadelGetDeviceAuthorizationRequest.mockResolvedValue({ deviceAuthorizationRequest });
    getAllSessions.mockResolvedValue([]);
    isSessionValid.mockResolvedValue(true);
  });

  test("does not set the check cookie or look up sessions when the lookup returns no request", async () => {
    zitadelGetDeviceAuthorizationRequest.mockResolvedValue({ deviceAuthorizationRequest: undefined });

    const result = await getDeviceAuthorizationRequest("ABCD-1234");

    expect(result).toEqual({ deviceAuthorizationRequest: undefined, nextUrl: undefined });
    expect(setDeviceCodeCheckCookie).not.toHaveBeenCalled();
    expect(getAllSessions).not.toHaveBeenCalled();
    expect(listSessions).not.toHaveBeenCalled();
  });

  test("does not set the check cookie when the lookup fails", async () => {
    zitadelGetDeviceAuthorizationRequest.mockRejectedValue(new Error("not found"));

    await expect(getDeviceAuthorizationRequest("ABCD-1234")).rejects.toThrow("not found");
    expect(setDeviceCodeCheckCookie).not.toHaveBeenCalled();
    expect(listSessions).not.toHaveBeenCalled();
  });

  test("continues to /loginname without session cookies and does not call listSessions", async () => {
    const result = await getDeviceAuthorizationRequest("ABCD-1234");

    expect(setDeviceCodeCheckCookie).toHaveBeenCalledWith("ABCD-1234");
    expect(listSessions).not.toHaveBeenCalled();
    expect(result).toEqual({
      deviceAuthorizationRequest,
      nextUrl: "/loginname?requestId=device_ABCD-1234",
    });
  });

  describe("with a single session in the browser", () => {
    const session = { id: "session-1", factors: { user: { id: "user-1", organizationId: "org-1" } } };

    beforeEach(() => {
      getAllSessions.mockResolvedValue([{ id: "session-1" }]);
      listSessions.mockResolvedValue({ sessions: [session] });
    });

    test("continues to the consent page with a valid session", async () => {
      const result = await getDeviceAuthorizationRequest("ABCD-1234");

      expect(isSessionValid).toHaveBeenCalledWith({ serviceConfig: { baseUrl: "https://example.com" }, session });
      expect(setDeviceCodeCheckCookie).toHaveBeenCalledWith("ABCD-1234");
      expect(result.nextUrl).toBe("/device/consent?sessionId=session-1&organization=org-1&requestId=device_ABCD-1234");
    });

    test("continues to /accounts when the session is not valid", async () => {
      isSessionValid.mockResolvedValue(false);

      const result = await getDeviceAuthorizationRequest("ABCD-1234");

      expect(result.nextUrl).toBe("/accounts?requestId=device_ABCD-1234");
    });

    test("continues to /accounts and does not throw when the session cannot be validated", async () => {
      isSessionValid.mockRejectedValue(new Error("unavailable"));

      const result = await getDeviceAuthorizationRequest("ABCD-1234");

      expect(result.nextUrl).toBe("/accounts?requestId=device_ABCD-1234");
    });
  });

  test("continues to /accounts with several sessions, even if only one is still live", async () => {
    getAllSessions.mockResolvedValue([{ id: "session-1" }, { id: "" }, { id: "session-2" }]);
    listSessions.mockResolvedValue({ sessions: [{ id: "session-1" }] });

    const result = await getDeviceAuthorizationRequest("ABCD-1234");

    expect(listSessions).toHaveBeenCalledWith({
      serviceConfig: { baseUrl: "https://example.com" },
      ids: ["session-1", "session-2"],
    });
    expect(setDeviceCodeCheckCookie).toHaveBeenCalledWith("ABCD-1234");
    expect(result.nextUrl).toBe("/accounts?requestId=device_ABCD-1234");
  });

  test("continues to /loginname when all session cookies point to ended sessions", async () => {
    getAllSessions.mockResolvedValue([{ id: "session-1" }]);
    listSessions.mockResolvedValue({ sessions: [] });

    const result = await getDeviceAuthorizationRequest("ABCD-1234");

    expect(result.nextUrl).toBe("/loginname?requestId=device_ABCD-1234");
  });

  test("continues to /loginname and does not throw when listSessions fails", async () => {
    getAllSessions.mockResolvedValue([{ id: "session-1" }]);
    listSessions.mockRejectedValue(new Error("unavailable"));

    const result = await getDeviceAuthorizationRequest("ABCD-1234");

    expect(setDeviceCodeCheckCookie).toHaveBeenCalledWith("ABCD-1234");
    expect(result.nextUrl).toBe("/loginname?requestId=device_ABCD-1234");
  });

  test("builds the next url only from the user code", async () => {
    const result = await getDeviceAuthorizationRequest("AB&next=https://evil.example");

    expect(result.nextUrl).toBe("/loginname?requestId=device_AB%26next%3Dhttps%3A%2F%2Fevil.example");
  });
});

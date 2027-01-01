import * as loginnameModule from "@/lib/actions/loginname";
import { loginWithSAMLAndSession } from "@/lib/server/saml";
import * as sessionModule from "@/lib/server/session";
import * as zitadelModule from "@/lib/server/zitadel";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/server/session");
vi.mock("@/lib/server/zitadel");
vi.mock("@/lib/actions/loginname");
vi.mock("@/lib/server/grpc/interceptors/error-classification", () => ({
  isClassifiedError: (error: unknown): boolean =>
    typeof error === "object" && error !== null && "code" in error && typeof (error as any).code === "number",
}));

vi.mock("@zitadel/client", () => ({
  Code: { FailedPrecondition: 9 },
  create: vi.fn(),
}));

describe("loginWithSAMLAndSession", () => {
  const mockServiceConfig = { baseUrl: "https://zitadel.example.com" };
  const mockSamlRequest = "saml-123";
  const mockSessionId = "session-123";

  let mockSessions: any[];
  let mockCookies: any[];

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});

    mockSessions = [
      {
        id: mockSessionId,
        factors: {
          user: {
            id: "user-123",
            loginName: "test@example.com",
            organizationId: "org-123",
          },
        },
      },
    ];

    mockCookies = [
      {
        id: mockSessionId,
        token: "token-123",
        loginName: "test@example.com",
        creationTs: new Date().toISOString(),
        expirationTs: new Date(Date.now() + 3600000).toISOString(),
        changeTs: new Date().toISOString(),
      },
    ];
  });

  const login = (sessions = mockSessions) =>
    loginWithSAMLAndSession({
      serviceConfig: mockServiceConfig as any,
      samlRequest: mockSamlRequest,
      sessionId: mockSessionId,
      sessions,
      sessionCookies: mockCookies,
    });

  it("should redirect to the SAML response URL when session is valid", async () => {
    vi.mocked(sessionModule.getSessionValidity).mockResolvedValue({ valid: true });
    vi.mocked(zitadelModule.createResponse).mockResolvedValue({
      url: "https://sp.example.com/acs",
      binding: { case: "redirect", value: {} },
    } as any);

    const result = await login();

    expect(result).toEqual({ redirect: "https://sp.example.com/acs" });
  });

  it("should redirect to re-authenticate when session is invalid", async () => {
    vi.mocked(sessionModule.getSessionValidity).mockResolvedValue({ valid: false });
    vi.mocked(loginnameModule.sendLoginname).mockResolvedValue({ redirect: "/password" });

    const result = await login();

    expect(result).toEqual({ redirect: "/password" });
    expect(loginnameModule.sendLoginname).toHaveBeenCalledWith({
      loginName: "test@example.com",
      organization: "org-123",
      requestId: `saml_${mockSamlRequest}`,
    });
    expect(zitadelModule.createResponse).not.toHaveBeenCalled();
  });

  it("should ask for a required password change after a recent second factor", async () => {
    vi.mocked(sessionModule.getSessionValidity).mockResolvedValue({ valid: false, passwordChange: true });

    const result = (await login()) as { redirect: string };

    expect(result.redirect).toMatch(/^\/password\/change\?/);
    expect(new URLSearchParams(result.redirect.split("?")[1]).get("requestId")).toBe(`saml_${mockSamlRequest}`);
    expect(loginnameModule.sendLoginname).not.toHaveBeenCalled();
    expect(zitadelModule.createResponse).not.toHaveBeenCalled();
  });

  it("should re-authenticate for a required password change when the second factor is old", async () => {
    vi.mocked(sessionModule.getSessionValidity).mockResolvedValue({ valid: false, passwordChange: false });
    vi.mocked(loginnameModule.sendLoginname).mockResolvedValue({ redirect: "/password" });

    const result = await login();

    expect(result).toEqual({ redirect: "/password" });
    expect(zitadelModule.createResponse).not.toHaveBeenCalled();
  });

  it.each([
    ["undefined", undefined],
    ["an error", { error: "errors.localAuthenticationNotAllowed" }],
  ])("should not create a SAML response for an invalid session when re-authentication returns %s", async (_, response) => {
    vi.mocked(sessionModule.getSessionValidity).mockResolvedValue({ valid: false });
    vi.mocked(loginnameModule.sendLoginname).mockResolvedValue(response as any);

    const result = await login();

    expect(result).toEqual({ error: "Session not found or invalid" });
    expect(zitadelModule.createResponse).not.toHaveBeenCalled();
  });

  it("should not create a SAML response for an invalid session without a user factor", async () => {
    vi.mocked(sessionModule.getSessionValidity).mockResolvedValue({ valid: false });

    const result = await login([{ id: mockSessionId, factors: {} }]);

    expect(result).toEqual({ error: "Session not found or invalid" });
    expect(loginnameModule.sendLoginname).not.toHaveBeenCalled();
    expect(zitadelModule.createResponse).not.toHaveBeenCalled();
  });
});

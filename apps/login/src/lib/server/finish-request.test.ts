import { finishOIDCRequest, finishSAMLRequest, redirectWithoutRequest } from "@/lib/server/finish-request";
import { createCallback, createResponse, getLoginSettings } from "@/lib/server/zitadel";
import { beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("@/lib/server/zitadel");
vi.mock("@zitadel/client", () => ({
  create: (_schema: unknown, value: unknown) => value,
}));

const serviceConfig = { baseUrl: "https://api.example.com" } as any;
const session = { sessionId: "session-1", sessionToken: "token-1" };

describe("finishing a request", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(createCallback).mockResolvedValue({ callbackUrl: "https://app.example.com/callback" } as any);
    vi.mocked(createResponse).mockResolvedValue({
      url: "https://sp.example.com/acs",
      binding: { case: "redirect", value: {} },
    } as any);
  });

  test("finishOIDCRequest finishes the auth request with the session", async () => {
    const result = await finishOIDCRequest({ serviceConfig, authRequestId: "V2_1", session });

    expect(createCallback).toHaveBeenCalledWith({
      serviceConfig,
      req: { authRequestId: "V2_1", callbackKind: { case: "session", value: session } },
    });
    expect(result).toEqual({ callbackUrl: "https://app.example.com/callback" });
  });

  test("finishSAMLRequest finishes the SAML request with the session", async () => {
    const result = await finishSAMLRequest({ serviceConfig, samlRequestId: "V2_2", session });

    expect(createResponse).toHaveBeenCalledWith({
      serviceConfig,
      req: { samlRequestId: "V2_2", responseKind: { case: "session", value: session } },
    });
    expect(result.url).toBe("https://sp.example.com/acs");
  });

  describe("redirectWithoutRequest", () => {
    const userSession = { factors: { user: { loginName: "test@example.com", organizationId: "org-123" } } } as any;

    test("uses the default redirect of the organization", async () => {
      vi.mocked(getLoginSettings).mockResolvedValue({ defaultRedirectUri: "https://portal.example.com" } as any);

      expect(await redirectWithoutRequest(serviceConfig, userSession)).toEqual({ redirect: "https://portal.example.com" });
      expect(getLoginSettings).toHaveBeenCalledWith({ serviceConfig, organization: "org-123" });
    });

    test.each([undefined, "", "javascript:alert(1)"])("falls back to the signed-in page for %j", async (uri) => {
      vi.mocked(getLoginSettings).mockResolvedValue({ defaultRedirectUri: uri } as any);

      expect(await redirectWithoutRequest(serviceConfig, userSession)).toEqual({
        redirect: "/signedin?loginName=test%40example.com&organization=org-123",
      });
    });
  });
});

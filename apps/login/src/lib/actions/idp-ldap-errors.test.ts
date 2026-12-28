import { createNewSessionForLDAP } from "@/lib/actions/idp";
import { Code, ConnectError } from "@connectrpc/connect";
import { beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("next/headers", () => ({
  headers: vi.fn().mockResolvedValue({}),
}));

vi.mock("next/navigation", () => ({
  redirect: vi.fn(),
}));

vi.mock("@/lib/server/cookies", () => ({
  getSessionCookieById: vi.fn(),
}));

vi.mock("@/lib/server/service-url", () => ({
  getServiceConfig: vi.fn().mockReturnValue({ serviceConfig: { baseUrl: "https://api.example.com" } }),
}));

vi.mock("@/lib/server/host", () => ({
  getInstanceHost: vi.fn(),
  getPublicHost: vi.fn(),
}));

vi.mock("@/lib/server/zitadel", () => ({
  startIdentityProviderFlow: vi.fn(),
  startLDAPIdentityProviderFlow: vi.fn(),
}));

vi.mock("@/lib/server/fingerprint", () => ({
  getBindingIdCookie: vi.fn(),
  addIdpFlowProof: vi.fn(),
}));

describe("createNewSessionForLDAP error handling", () => {
  let mockStartLDAP: any;

  const command = { username: "user@example.com", password: "secret", idpId: "idp1", link: false };

  beforeEach(async () => {
    vi.clearAllMocks();
    const { startLDAPIdentityProviderFlow } = await import("@/lib/server/zitadel");
    mockStartLDAP = vi.mocked(startLDAPIdentityProviderFlow);
  });

  test("returns an error result instead of throwing when the API rejects the LDAP credentials", async () => {
    mockStartLDAP.mockRejectedValue(new ConnectError("Login at External IDP failed (COMMAND-nzun2i)", Code.InvalidArgument));

    await expect(createNewSessionForLDAP(command)).resolves.toEqual({ error: "Invalid username or password" });
  });

  test("returns an error result when the API answers unauthenticated", async () => {
    mockStartLDAP.mockRejectedValue(new ConnectError("unauthenticated", Code.Unauthenticated));

    await expect(createNewSessionForLDAP(command)).resolves.toEqual({ error: "Invalid username or password" });
  });

  test("still throws on infrastructure errors", async () => {
    mockStartLDAP.mockRejectedValue(new ConnectError("backend down", Code.Unavailable));

    await expect(createNewSessionForLDAP(command)).rejects.toThrow("backend down");
  });
});
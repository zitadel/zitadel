import { beforeEach, describe, expect, test, vi } from "vitest";
import { getOrganizationFromScope, getRequestOrganization } from "./request-organization";

vi.mock("@/lib/server/zitadel", () => ({
  getAuthRequest: vi.fn(),
  getOrgsByDomain: vi.fn(),
}));

const serviceConfig = { baseUrl: "https://example.com" } as any;

describe("getOrganizationFromScope", () => {
  let getOrgsByDomain: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    vi.clearAllMocks();
    const zitadel = await import("@/lib/server/zitadel");
    getOrgsByDomain = vi.mocked(zitadel.getOrgsByDomain);
  });

  test("reads the organization id scope", async () => {
    const result = await getOrganizationFromScope({
      serviceConfig,
      scope: ["openid", "urn:zitadel:iam:org:id:123456"],
    });

    expect(result).toEqual({ organization: "123456", orgDomain: "" });
    expect(getOrgsByDomain).not.toHaveBeenCalled();
  });

  test("prefers the organization id scope over the domain scope", async () => {
    const result = await getOrganizationFromScope({
      serviceConfig,
      scope: ["urn:zitadel:iam:org:domain:primary:example.com", "urn:zitadel:iam:org:id:123456"],
    });

    expect(result).toEqual({ organization: "123456", orgDomain: "" });
    expect(getOrgsByDomain).not.toHaveBeenCalled();
  });

  test("resolves the domain scope when one organization owns the domain", async () => {
    getOrgsByDomain.mockResolvedValue({ result: [{ id: "777" }] });

    const result = await getOrganizationFromScope({
      serviceConfig,
      scope: ["openid", "urn:zitadel:iam:org:domain:primary:example.com"],
    });

    expect(getOrgsByDomain).toHaveBeenCalledWith({ serviceConfig, domain: "example.com" });
    expect(result).toEqual({ organization: "777", orgDomain: "example.com" });
  });

  test("returns no organization when the domain is not owned by exactly one organization", async () => {
    getOrgsByDomain.mockResolvedValue({ result: [{ id: "777" }, { id: "888" }] });

    const result = await getOrganizationFromScope({
      serviceConfig,
      scope: ["urn:zitadel:iam:org:domain:primary:example.com"],
    });

    expect(result).toEqual({ organization: "", orgDomain: "" });
  });

  test("returns no organization when the request asks for none", async () => {
    const result = await getOrganizationFromScope({ serviceConfig, scope: ["openid", "profile"] });

    expect(result).toEqual({ organization: "", orgDomain: "" });
  });
});

describe("getRequestOrganization", () => {
  let getAuthRequest: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    vi.clearAllMocks();
    const zitadel = await import("@/lib/server/zitadel");
    getAuthRequest = vi.mocked(zitadel.getAuthRequest);
  });

  test("reads the scope of an OIDC auth request", async () => {
    getAuthRequest.mockResolvedValue({ authRequest: { scope: ["openid", "urn:zitadel:iam:org:id:123456"] } });

    const result = await getRequestOrganization({ serviceConfig, requestId: "oidc_abc" });

    expect(getAuthRequest).toHaveBeenCalledWith({ serviceConfig, authRequestId: "abc" });
    expect(result).toEqual({ organization: "123456", orgDomain: "" });
  });

  test("returns no organization for an OIDC auth request without an organization scope", async () => {
    getAuthRequest.mockResolvedValue({ authRequest: { scope: ["openid"] } });

    const result = await getRequestOrganization({ serviceConfig, requestId: "oidc_abc" });

    expect(result).toEqual({ organization: "", orgDomain: "" });
  });

  test.each(["saml_abc", "device_abc"])("returns no organization for %s without looking it up", async (requestId) => {
    const result = await getRequestOrganization({ serviceConfig, requestId });

    expect(result).toEqual({ organization: "", orgDomain: "" });
    expect(getAuthRequest).not.toHaveBeenCalled();
  });
});

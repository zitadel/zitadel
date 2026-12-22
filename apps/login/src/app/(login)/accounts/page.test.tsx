import { isValidElement, ReactElement, ReactNode } from "react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import Page from "./page";

vi.mock("@/lib/server/zitadel", () => ({
  getAuthRequest: vi.fn(),
  getBrandingSettings: vi.fn(),
  getDefaultOrg: vi.fn(),
  getOrgsByDomain: vi.fn(),
  listSessions: vi.fn(),
}));

vi.mock("@/lib/server/cookies", () => ({
  getAllSessions: vi.fn(),
}));

vi.mock("@/lib/server/service-url", () => ({
  getServiceConfig: vi.fn(() => ({ serviceConfig: { baseUrl: "https://example.com" } })),
}));

vi.mock("@/components/sessions-list", () => ({
  SessionsList: vi.fn(() => null),
}));

vi.mock("@/components/dynamic-theme", () => ({
  DynamicTheme: vi.fn(({ children }: { children: ReactNode }) => children),
}));

vi.mock("@/components/translated", () => ({
  Translated: vi.fn(() => null),
}));

vi.mock("next-intl/server", () => ({
  getTranslations: vi.fn(async () => (key: string) => key),
}));

vi.mock("next/headers", () => ({
  headers: vi.fn(() => new Headers()),
}));

const ORG_A = "111111";
const ORG_B = "222222";

const aliceSession = {
  id: "session-alice",
  factors: { user: { id: "alice", loginName: "alice@example.com", organizationId: ORG_A } },
};
const bobSession = {
  id: "session-bob",
  factors: { user: { id: "bob", loginName: "bob@example.com", organizationId: ORG_B } },
};

function findElements(node: ReactNode, match: (element: ReactElement<any>) => boolean): ReactElement<any>[] {
  if (Array.isArray(node)) {
    return node.flatMap((child) => findElements(child, match));
  }
  if (!isValidElement(node)) {
    return [];
  }
  const element = node as ReactElement<any>;
  return [...(match(element) ? [element] : []), ...findElements(element.props.children, match)];
}

async function renderPage(searchParams: Record<string, string>) {
  const { SessionsList } = await import("@/components/sessions-list");
  const tree = await Page({ searchParams: Promise.resolve(searchParams) });

  const addAnotherHref = findElements(tree, (element) => typeof element.props.href === "string")[0]?.props.href;
  const listedSessions = findElements(tree, (element) => element.type === SessionsList)[0]?.props.sessions;

  return { addAnotherHref: addAnotherHref as string, listedSessions: listedSessions as (typeof aliceSession)[] };
}

describe("accounts page", () => {
  let getAuthRequest: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    vi.clearAllMocks();
    const zitadel = await import("@/lib/server/zitadel");
    const cookies = await import("@/lib/server/cookies");

    getAuthRequest = vi.mocked(zitadel.getAuthRequest);
    vi.mocked(zitadel.getBrandingSettings).mockResolvedValue({} as any);
    vi.mocked(zitadel.getDefaultOrg).mockResolvedValue({ id: "default-org" } as any);
    vi.mocked(zitadel.listSessions).mockResolvedValue({ sessions: [aliceSession, bobSession] } as any);
    vi.mocked(cookies.getAllSessions).mockResolvedValue([
      { id: aliceSession.id, loginName: "alice@example.com", organization: ORG_A },
      { id: bobSession.id, loginName: "bob@example.com", organization: ORG_B },
    ] as any);
  });

  // #13239: the login puts the organization of the first user it found on the URL.
  test("does not scope 'Add another account' to the first account's organization when the request names none", async () => {
    getAuthRequest.mockResolvedValue({ authRequest: { scope: ["openid"] } });

    const { addAnotherHref, listedSessions } = await renderPage({
      requestId: "oidc_abc",
      organization: ORG_A,
      loginName: "alice@example.com",
    });

    expect(addAnotherHref).toBe("/loginname?requestId=oidc_abc");
    expect(listedSessions.map((s) => s.id)).toEqual([aliceSession.id, bobSession.id]);
  });

  test("keeps the organization the request is scoped to", async () => {
    getAuthRequest.mockResolvedValue({ authRequest: { scope: ["openid", `urn:zitadel:iam:org:id:${ORG_A}`] } });

    const { addAnotherHref, listedSessions } = await renderPage({ requestId: "oidc_abc", organization: ORG_A });

    expect(addAnotherHref).toBe(`/loginname?requestId=oidc_abc&organization=${ORG_A}`);
    expect(listedSessions.map((s) => s.id)).toEqual([aliceSession.id]);
  });

  test("uses the request's organization even when the URL names another one", async () => {
    getAuthRequest.mockResolvedValue({ authRequest: { scope: [`urn:zitadel:iam:org:id:${ORG_B}`] } });

    const { addAnotherHref } = await renderPage({ requestId: "oidc_abc", organization: ORG_A });

    expect(addAnotherHref).toBe(`/loginname?requestId=oidc_abc&organization=${ORG_B}`);
  });

  test("does not carry the first account's organization for a SAML request", async () => {
    const { addAnotherHref } = await renderPage({ requestId: "saml_abc", organization: ORG_A });

    expect(addAnotherHref).toBe("/loginname?requestId=saml_abc");
    expect(getAuthRequest).not.toHaveBeenCalled();
  });

  test("keeps the URL's organization without a login request", async () => {
    const { addAnotherHref } = await renderPage({ organization: ORG_A, orgDomain: "a.example.com" });

    expect(addAnotherHref).toBe(`/loginname?organization=${ORG_A}&orgDomain=a.example.com`);
    expect(getAuthRequest).not.toHaveBeenCalled();
  });

  test("falls back to the URL's organization when the request cannot be read", async () => {
    getAuthRequest.mockRejectedValue(new Error("not found"));

    const { addAnotherHref } = await renderPage({ requestId: "oidc_abc", organization: ORG_A });

    expect(addAnotherHref).toBe(`/loginname?requestId=oidc_abc&organization=${ORG_A}`);
  });
});

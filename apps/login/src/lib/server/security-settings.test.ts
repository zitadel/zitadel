import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("@/lib/server/deployment", () => ({
  hasSystemUserCredentials: () => false,
  hasLoginClientKey: () => false,
  hasServiceUserToken: () => true,
}));

describe("getIframeOrigins", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv("ZITADEL_SERVICE_USER_TOKEN", "token");
    fetchMock.mockReset();
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({ settings: { embeddedIframe: { enabled: true, allowedOrigins: ["https://a.example"] } } }),
        {
          status: 200,
        },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  test("sends the public host once when CUSTOM_REQUEST_HEADERS uses a different case", async () => {
    vi.stubEnv("CUSTOM_REQUEST_HEADERS", "X-Zitadel-Public-Host:login.example.com");
    const { getIframeOrigins } = await import("./security-settings");

    const origins = await getIframeOrigins("https://api.example.com", "instance.example.com", "login.example.com");

    expect(origins).toEqual(["https://a.example"]);
    const headers = new Headers(fetchMock.mock.calls[0][1].headers);
    expect(headers.get("x-zitadel-public-host")).toBe("login.example.com");
    expect(headers.get("x-zitadel-instance-host")).toBe("instance.example.com");
  });

  test("removes a header regardless of case", async () => {
    vi.stubEnv("CUSTOM_REQUEST_HEADERS", "X-Zitadel-Instance-Host:");
    const { getIframeOrigins } = await import("./security-settings");

    await getIframeOrigins("https://api.example.com", "instance.example.com", "login.example.com");

    const headers = new Headers(fetchMock.mock.calls[0][1].headers);
    expect(headers.has("x-zitadel-instance-host")).toBe(false);
    expect(headers.get("x-zitadel-public-host")).toBe("login.example.com");
  });
});

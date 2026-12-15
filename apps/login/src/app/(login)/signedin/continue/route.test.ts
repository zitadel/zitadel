import { APP_REDIRECT_COOKIE_NAME, createAppRedirectCookieValue } from "@/lib/server/app-success-page";
import * as authFlowModule from "@/lib/server/auth-flow";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "./route";

vi.mock("@/lib/server/auth-flow");
vi.mock("@/lib/server/zitadel");

const callbackUrl = "com.example.app://callback?code=abc";

function postRequest(
  fields: Record<string, string>,
  { headers = { "sec-fetch-site": "same-origin" }, cookie }: { headers?: Record<string, string>; cookie?: string } = {},
) {
  const body = new URLSearchParams(fields);
  return new NextRequest("https://login.example.com/signedin/continue", {
    method: "POST",
    headers: {
      host: "login.example.com",
      "content-type": "application/x-www-form-urlencoded",
      ...headers,
      ...(cookie ? { cookie } : {}),
    },
    body: body.toString(),
  });
}

describe("POST /signedin/continue", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("ZITADEL_SESSION_COOKIE_SECRET", "test-session-cookie-secret-at-least-32-chars");
    // the base path of ZITADEL Cloud and the official container image
    vi.stubEnv("NEXT_PUBLIC_BASE_PATH", "/ui/v2/login");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("completes the request and redirects to the app with 303", async () => {
    vi.mocked(authFlowModule.completeAuthFlow).mockResolvedValue({ redirect: callbackUrl });

    const response = await POST(postRequest({ requestId: "oidc_1", sessionId: "s1" }));

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(callbackUrl);
    expect(authFlowModule.completeAuthFlow).toHaveBeenCalledWith(
      { sessionId: "s1", requestId: "oidc_1" },
      { skipAppSuccessPage: true },
    );
    const cookie = response.cookies.get(APP_REDIRECT_COOKIE_NAME);
    expect(cookie?.httpOnly).toBe(true);
    expect(cookie?.path).toBe("/ui/v2/login/signedin/continue");
  });

  it("rejects a cross-site post", async () => {
    const response = await POST(
      postRequest({ requestId: "oidc_1", sessionId: "s1" }, { headers: { "sec-fetch-site": "cross-site" } }),
    );

    expect(response.status).toBe(403);
    expect(authFlowModule.completeAuthFlow).not.toHaveBeenCalled();
  });

  it.each([
    ["a SAML request", { requestId: "saml_1", sessionId: "s1" }],
    ["no session", { requestId: "oidc_1" }],
    ["no request", { sessionId: "s1" }],
  ])("rejects %s", async (_, fields) => {
    const response = await POST(postRequest(fields as Record<string, string>));

    expect(response.status).toBe(400);
    expect(authFlowModule.completeAuthFlow).not.toHaveBeenCalled();
  });

  it("sends the stored callback again on a second tap", async () => {
    const value = createAppRedirectCookieValue({ requestId: "oidc_1", sessionId: "s1", url: callbackUrl });

    const response = await POST(
      postRequest(
        { requestId: "oidc_1", sessionId: "s1" },
        { cookie: `${APP_REDIRECT_COOKIE_NAME}=${encodeURIComponent(value)}` },
      ),
    );

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(callbackUrl);
    expect(authFlowModule.completeAuthFlow).not.toHaveBeenCalled();
  });

  it("ignores a stored callback of another session", async () => {
    vi.mocked(authFlowModule.completeAuthFlow).mockResolvedValue({ redirect: "/signedin?loginName=user" });
    const value = createAppRedirectCookieValue({ requestId: "oidc_1", sessionId: "s2", url: callbackUrl });

    const response = await POST(
      postRequest(
        { requestId: "oidc_1", sessionId: "s1" },
        { cookie: `${APP_REDIRECT_COOKIE_NAME}=${encodeURIComponent(value)}` },
      ),
    );

    expect(authFlowModule.completeAuthFlow).toHaveBeenCalled();
    expect(response.headers.get("location")).toBe("https://login.example.com/ui/v2/login/signedin?loginName=user");
  });

  it("follows a relative redirect, e.g. to re-authenticate", async () => {
    vi.mocked(authFlowModule.completeAuthFlow).mockResolvedValue({ redirect: "/password?loginName=user" });

    const response = await POST(postRequest({ requestId: "oidc_1", sessionId: "s1" }));

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("https://login.example.com/ui/v2/login/password?loginName=user");
    expect(response.cookies.get(APP_REDIRECT_COOKIE_NAME)).toBeUndefined();
  });

  it("blocks an unsafe callback URL", async () => {
    vi.mocked(authFlowModule.completeAuthFlow).mockResolvedValue({ redirect: "javascript:alert(1)" });

    const response = await POST(postRequest({ requestId: "oidc_1", sessionId: "s1" }));

    expect(response.status).toBe(400);
  });

  it("goes back to the success page with an error", async () => {
    vi.mocked(authFlowModule.completeAuthFlow).mockResolvedValue({ error: "Session not found or invalid" });

    const response = await POST(postRequest({ requestId: "oidc_1", sessionId: "s1", organization: "o1" }));

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(
      "https://login.example.com/ui/v2/login/signedin?requestId=oidc_1&sessionId=s1&organization=o1&error=app-redirect",
    );
  });
});

// End-to-end reproduction of a second factor bypass on the password change of Login V2.
//
// An attacker who knows a user's current password, but not the second factor, enters the login
// name and the password, stops at the TOTP page, opens /password/change of the same session and sets
// a new password. The login stays protected by the second factor, but the owner is locked out.
//
// The spec is self-contained (no dotenv, no shared helpers) and runs against a running API and login:
//
//   ZITADEL_API_URL=http://localhost:8082 ZITADEL_ADMIN_TOKEN=<pat> \
//   LOGIN_BASE_URL=http://localhost:3000/ui/v2/login/ \
//   pnpm exec playwright test acceptance/tests/password-change-mfa-bypass.spec.ts
import { faker } from "@faker-js/faker";
import { Authenticator } from "@otplib/core";
import { createDigest, createRandomBytes } from "@otplib/plugin-crypto";
import { keyDecoder, keyEncoder } from "@otplib/plugin-thirty-two";
import { expect, test } from "@playwright/test";
import { createHash, randomBytes } from "node:crypto";

const apiURL = process.env.ZITADEL_API_URL ?? "http://localhost:8082";
const loginURL = process.env.LOGIN_BASE_URL ?? "http://localhost:3000/ui/v2/login/";
const currentPassword = "Password1!";

test.use({
  baseURL: loginURL,
  screenshot: "only-on-failure",
  // optional: reuse an already installed browser instead of the one Playwright pins
  launchOptions: process.env.PLAYWRIGHT_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH } : {},
});

async function api(method: string, path: string, body?: unknown): Promise<any> {
  const response = await fetch(`${apiURL}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${process.env.ZITADEL_ADMIN_TOKEN}`,
      "Content-Type": "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  expect(response.ok, `${method} ${path}: ${response.status} ${text}`).toBeTruthy();
  return text ? JSON.parse(text) : {};
}

const authenticator = new Authenticator({ createDigest, createRandomBytes, keyDecoder, keyEncoder });

// A user with a verified email, a password and a verified TOTP.
async function createUserWithTOTP(username: string, changeRequired = false): Promise<{ userId: string; secret: string }> {
  const { userId } = await api("POST", "/v2/users/human", {
    username,
    profile: { givenName: faker.person.firstName(), familyName: faker.person.lastName() },
    email: { email: username, isVerified: true },
    password: { password: currentPassword, changeRequired },
  });
  const { secret } = await api("POST", `/v2/users/${userId}/totp`, {});
  await api("POST", `/v2/users/${userId}/totp/verify`, { code: authenticator.generate(secret) });
  return { userId, secret };
}

async function passwordChanged(userId: string): Promise<string | undefined> {
  const { user } = await api("GET", `/v2/users/${userId}`);
  return user?.human?.passwordChanged;
}

test("password change is refused before the second factor", async ({ page }) => {
  // a dev server compiles each page on its first request
  test.setTimeout(180_000);
  const username = faker.internet.email().toLowerCase();
  const { userId } = await createUserWithTOTP(username);
  const before = await passwordChanged(userId);
  expect(before, "the user has no password change date").toBeTruthy();

  try {
    // The attacker enters the login name and the known password. The login stops at the TOTP code.
    await page.goto("./loginname");
    await page.waitForLoadState("networkidle");
    await page.getByTestId("username-text-input").pressSequentially(username);
    await page.getByTestId("submit-button").click();
    await page.waitForURL(/\/password\?/);
    await page.waitForLoadState("networkidle");
    await page.getByTestId("password-text-input").fill(currentPassword);
    await page.getByTestId("submit-button").click();
    await expect(page.getByTestId("code-text-input"), "the login did not stop at the TOTP code").toBeVisible({
      timeout: 60_000,
    });

    // Instead of entering a code, the attacker opens the password change page of the same session.
    await page.goto("./password/change?" + new URLSearchParams({ loginName: username }));
    await page.waitForLoadState("networkidle");
    const currentField = page.getByTestId("password-change-current-text-input");
    const formShown = await currentField
      .waitFor({ state: "visible", timeout: 60_000 })
      .then(() => true)
      .catch(() => false);
    if (formShown) {
      await currentField.pressSequentially(currentPassword);
      await page.getByTestId("password-change-text-input").pressSequentially("Pwned-Password1!");
      await page.getByTestId("password-change-confirm-text-input").pressSequentially("Pwned-Password1!");
      // wait for the server action of the form, not just for the click
      const submitted = page.waitForResponse(
        (response) => response.request().method() === "POST" && response.url().includes("/password/change"),
        { timeout: 60_000 },
      );
      await page.getByTestId("submit-button").click();
      await submitted;
    }

    // The password must not have changed. Poll a while so a late projection still fails the test.
    for (let i = 0; i < 10; i++) {
      expect(await passwordChanged(userId), "password changed without the second factor").toEqual(before);
      await page.waitForTimeout(500);
    }
  } finally {
    await api("DELETE", `/v2/users/${userId}`);
  }
});

test("a required password change is asked for after the second factor", async ({ page }) => {
  test.setTimeout(180_000);
  const username = faker.internet.email().toLowerCase();
  const { userId, secret } = await createUserWithTOTP(username, true);
  const before = await passwordChanged(userId);

  try {
    await page.goto("./loginname");
    await page.waitForLoadState("networkidle");
    await page.getByTestId("username-text-input").pressSequentially(username);
    await page.getByTestId("submit-button").click();
    await page.waitForURL(/\/password\?/);
    await page.waitForLoadState("networkidle");
    await page.getByTestId("password-text-input").fill(currentPassword);
    await page.getByTestId("submit-button").click();

    // the second factor comes first, the password change only after it
    await expect(page.getByTestId("code-text-input"), "the login did not ask for the TOTP code first").toBeVisible({
      timeout: 60_000,
    });
    await page.getByTestId("code-text-input").pressSequentially(authenticator.generate(secret));
    await page.getByTestId("submit-button").click();
    await page.waitForURL(/\/password\/change\?/, { timeout: 60_000 });
    await page.waitForLoadState("networkidle");

    const newPassword = "Changed-Password1!";
    await page.getByTestId("password-change-current-text-input").pressSequentially(currentPassword);
    await page.getByTestId("password-change-text-input").pressSequentially(newPassword);
    await page.getByTestId("password-change-confirm-text-input").pressSequentially(newPassword);
    await page.getByTestId("submit-button").click();

    // the login continues past the change page and the password was changed
    await page.waitForURL((url) => !url.pathname.includes("/password/change"), { timeout: 60_000 });
    expect(page.url(), "the login asked for the second factor again after the change").not.toMatch(/\/(otp|u2f|mfa)\b/);
    await expect.poll(() => passwordChanged(userId), { timeout: 10_000 }).not.toEqual(before);
  } finally {
    await api("DELETE", `/v2/users/${userId}`);
  }
});

// An OIDC client of the instance, and Login V2 as the instance's login UI.
async function createOIDCClient(redirectUri: string): Promise<{ clientId: string; projectId: string }> {
  await api("PUT", "/v2/features/instance", {
    loginV2: { required: true, baseUri: loginURL.replace(/\/$/, "") },
  });
  const { id: projectId } = await api("POST", "/management/v1/projects", { name: `pw-change-${Date.now()}` });
  const { clientId } = await api("POST", `/management/v1/projects/${projectId}/apps/oidc`, {
    name: "pw-change",
    redirectUris: [redirectUri],
    responseTypes: ["OIDC_RESPONSE_TYPE_CODE"],
    grantTypes: ["OIDC_GRANT_TYPE_AUTHORIZATION_CODE"],
    appType: "OIDC_APP_TYPE_USER_AGENT",
    authMethodType: "OIDC_AUTH_METHOD_TYPE_NONE",
    devMode: true,
  });
  return { clientId, projectId };
}

test("an OIDC login asks for a required password change after the second factor and completes", async ({ page }) => {
  test.setTimeout(240_000);
  const username = faker.internet.email().toLowerCase();
  const { userId, secret } = await createUserWithTOTP(username, true);
  const before = await passwordChanged(userId);
  const redirectUri = "http://localhost:9876/callback";
  const { clientId, projectId } = await createOIDCClient(redirectUri);

  try {
    const verifier = randomBytes(32).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const authorize = new URL(`${apiURL}/oauth/v2/authorize`);
    authorize.search = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: "openid",
      code_challenge: challenge,
      code_challenge_method: "S256",
    }).toString();

    // the callback is not served: only the request to it is of interest
    const callback = page.waitForRequest((request) => request.url().startsWith(redirectUri), { timeout: 120_000 });

    await page.goto(authorize.toString());
    await page.waitForURL(/\/loginname\?/, { timeout: 60_000 });
    await page.waitForLoadState("networkidle");
    await page.getByTestId("username-text-input").pressSequentially(username);
    await page.getByTestId("submit-button").click();
    await page.waitForURL(/\/password\?/);
    await page.waitForLoadState("networkidle");
    await page.getByTestId("password-text-input").fill(currentPassword);
    await page.getByTestId("submit-button").click();

    // the second factor comes first
    await expect(page.getByTestId("code-text-input"), "the login did not ask for the TOTP code first").toBeVisible({
      timeout: 60_000,
    });
    await page.getByTestId("code-text-input").pressSequentially(authenticator.generate(secret));
    await page.getByTestId("submit-button").click();

    // then the change, for the same OIDC request
    await page.waitForURL(/\/password\/change\?.*requestId=oidc_/, { timeout: 60_000 });
    await page.waitForLoadState("networkidle");
    const newPassword = "Changed-Password1!";
    await page.getByTestId("password-change-current-text-input").pressSequentially(currentPassword);
    await page.getByTestId("password-change-text-input").pressSequentially(newPassword);
    await page.getByTestId("password-change-confirm-text-input").pressSequentially(newPassword);
    await page.getByTestId("submit-button").click();

    // and the OIDC flow completes with a code, without asking for the second factor again
    const code = new URL((await callback).url()).searchParams.get("code");
    expect(code, "the OIDC flow did not complete with a code").toBeTruthy();
    await expect.poll(() => passwordChanged(userId), { timeout: 10_000 }).not.toEqual(before);
  } finally {
    await api("DELETE", `/v2/users/${userId}`);
    await api("DELETE", `/management/v1/projects/${projectId}`);
  }
});

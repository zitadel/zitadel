import {
  deleteRegistrationState,
  getRegistrationState,
  setRegistrationState,
  type RegistrationState,
} from "@/lib/server/registration-state";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const { jar, browser, setBrowserCookie, deleteCookie } = vi.hoisted(() => {
  const jar = new Map<string, string>();
  const browser = { bindingId: "binding-id-1" };

  return {
    jar,
    browser,
    setBrowserCookie: vi.fn(async (name: string, value: string) => {
      jar.set(name, value);
    }),
    deleteCookie: vi.fn((name: string) => jar.delete(name)),
  };
});

vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined),
    delete: deleteCookie,
  })),
}));

vi.mock("@/lib/server/fingerprint", () => ({
  getOrSetBindingId: vi.fn(async () => browser.bindingId),
  getBindingIdCookie: vi.fn(async () =>
    browser.bindingId ? { value: browser.bindingId } : undefined,
  ),
  setBrowserCookie,
}));

const registration: RegistrationState = {
  email: "new@example.com",
  firstName: "New",
  lastName: "User",
  organization: "org-1",
  requestId: "request-1",
};

describe("registration state cookie", () => {
  beforeEach(() => {
    vi.stubEnv(
      "ZITADEL_SESSION_COOKIE_SECRET",
      "test-session-cookie-secret-at-least-32-chars",
    );
    jar.clear();
    browser.bindingId = "binding-id-1";
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  test("encrypts and retrieves registration data", async () => {
    await setRegistrationState(registration);

    expect(await getRegistrationState()).toEqual(registration);

    const cookie = jar.get("registrationState");

    expect(cookie).toBeDefined();
    expect(cookie).not.toContain(registration.email);
    expect(cookie).not.toContain(registration.firstName);
    expect(cookie).not.toContain(registration.lastName);
  });

  test("sets a short-lived browser cookie", async () => {
    await setRegistrationState(registration);

    expect(setBrowserCookie).toHaveBeenCalledWith(
      "registrationState",
      expect.any(String),
      300,
    );
  });

  test("rejects modified encrypted data", async () => {
    await setRegistrationState(registration);

    const cookie = jar.get("registrationState")!;
    const parts = cookie.split(".");
    const replacement = parts[3][0] === "A" ? "B" : "A";

    parts[3] = replacement + parts[3].slice(1);
    jar.set("registrationState", parts.join("."));

    expect(await getRegistrationState()).toBeUndefined();
  });

  test("rejects registration data from another browser", async () => {
    await setRegistrationState(registration);

    browser.bindingId = "binding-id-2";

    expect(await getRegistrationState()).toBeUndefined();
  });

  test("returns undefined when the browser binding cookie is missing", async () => {
    await setRegistrationState(registration);

    browser.bindingId = "";

    expect(await getRegistrationState()).toBeUndefined();
  });

  test("rejects expired registration data", async () => {
    const now = new Date("2026-12-26T12:00:00.000Z");

    vi.useFakeTimers();
    vi.setSystemTime(now);

    await setRegistrationState(registration);

    vi.setSystemTime(new Date(now.getTime() + 301_000));

    expect(await getRegistrationState()).toBeUndefined();
  });

  test("returns undefined when the cookie is missing", async () => {
    expect(await getRegistrationState()).toBeUndefined();
  });

  test("deletes registration state", async () => {
    await setRegistrationState(registration);

    await deleteRegistrationState();

    expect(jar.has("registrationState")).toBe(false);
    expect(deleteCookie).toHaveBeenCalledWith("registrationState");
  });

  test("rejects invalid registration data", async () => {
    await expect(
      setRegistrationState({
        ...registration,
        email: "",
      }),
    ).rejects.toThrow("Invalid registration state.");

    expect(setBrowserCookie).not.toHaveBeenCalled();
  });

  test("supports secret rotation", async () => {
    vi.stubEnv(
      "ZITADEL_SESSION_COOKIE_SECRET",
      "old-session-cookie-secret-at-least-32-chars",
    );

    await setRegistrationState(registration);

    vi.stubEnv(
      "ZITADEL_SESSION_COOKIE_SECRET",
      "new-session-cookie-secret-at-least-32-chars,old-session-cookie-secret-at-least-32-chars",
    );

    expect(await getRegistrationState()).toEqual(registration);
  });

  test("does not persist unexpected registration properties", async () => {
    await setRegistrationState({
      ...registration,
      unexpected: "should-not-be-stored",
    } as RegistrationState & { unexpected: string });

    expect(await getRegistrationState()).toEqual(registration);
    expect(await getRegistrationState()).not.toHaveProperty("unexpected");
  });
});

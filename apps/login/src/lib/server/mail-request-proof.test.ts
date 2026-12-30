import { getBindingIdCookie, getOrSetBindingId, setBrowserCookie } from "@/lib/server/fingerprint";
import { createIdpFlowProof } from "@/lib/server/idp-flow-proof";
import {
  createMailRequestProof,
  isMailRequestProofValid,
  MAIL_REQUEST_PROOF_MAX_AGE_SECONDS,
  MAIL_REQUESTS_COOKIE,
  mailLinkRequestParams,
  MAX_MAIL_REQUESTS,
  resolveMailLinkRequestId,
} from "@/lib/server/mail-request-proof";
import { cookies } from "next/headers";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("next/headers", () => ({ cookies: vi.fn() }));
vi.mock("@/lib/server/fingerprint", () => ({
  getBindingIdCookie: vi.fn(),
  getOrSetBindingId: vi.fn(),
  setBrowserCookie: vi.fn(),
}));

const REQUEST_ID = "oidc_V2_329474821345098765";
const MAIL_ID = "mail-1";

// one cookie jar per browser, the tests switch between them
let jars: Record<string, Record<string, string>>;
let jar: Record<string, string>;

function useBrowser(bindingId: string | undefined) {
  jar = jars[bindingId ?? ""] ??= {};
  vi.mocked(getOrSetBindingId).mockResolvedValue(bindingId ?? "new-browser");
  vi.mocked(getBindingIdCookie).mockResolvedValue(bindingId ? { name: "bindingId", value: bindingId } : undefined);
}

function storedRequests(): [string, string, string][] {
  return JSON.parse(jar[MAIL_REQUESTS_COOKIE] ?? "[]");
}

/** Asks for a mail in the current browser and returns the parameters of its link. */
async function sendMail(requestId: string): Promise<{ requestId: string | undefined; mailId: string | undefined }> {
  const params = new URLSearchParams(await mailLinkRequestParams(requestId));
  return { requestId: params.get("requestId") ?? undefined, mailId: params.get("mailId") ?? undefined };
}

describe("mail-request-proof", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("ZITADEL_SESSION_COOKIE_SECRET", "test-session-cookie-secret-at-least-32-chars");

    jars = {};
    vi.mocked(cookies).mockImplementation(
      async () => ({ get: (name: string) => (name in jar ? { name, value: jar[name] } : undefined) }) as any,
    );
    vi.mocked(setBrowserCookie).mockImplementation(async (name: string, value: string) => {
      jar[name] = value;
      return undefined as any;
    });
    useBrowser("browser-1");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  describe("proof", () => {
    const proof = () => createMailRequestProof("browser-1", REQUEST_ID, MAIL_ID);

    test("is valid for the browser, the request and the mail it was created for", () => {
      expect(isMailRequestProofValid(proof(), "browser-1", REQUEST_ID, MAIL_ID)).toBe(true);
    });

    test("is rejected for another browser, request or mail, or missing values", () => {
      expect(isMailRequestProofValid(proof(), "browser-2", REQUEST_ID, MAIL_ID)).toBe(false);
      expect(isMailRequestProofValid(proof(), undefined, REQUEST_ID, MAIL_ID)).toBe(false);
      expect(isMailRequestProofValid(proof(), "browser-1", "oidc_V2_456", MAIL_ID)).toBe(false);
      expect(isMailRequestProofValid(proof(), "browser-1", undefined, MAIL_ID)).toBe(false);
      expect(isMailRequestProofValid(proof(), "browser-1", REQUEST_ID, "mail-2")).toBe(false);
      expect(isMailRequestProofValid(proof(), "browser-1", REQUEST_ID, undefined)).toBe(false);
      expect(isMailRequestProofValid(undefined, "browser-1", REQUEST_ID, MAIL_ID)).toBe(false);
      expect(isMailRequestProofValid("v1.9999999999.forged", "browser-1", REQUEST_ID, MAIL_ID)).toBe(false);
    });

    test("expires", () => {
      const now = Date.now();
      const value = createMailRequestProof("browser-1", REQUEST_ID, MAIL_ID, now);

      const lifetime = MAIL_REQUEST_PROOF_MAX_AGE_SECONDS * 1000;
      expect(isMailRequestProofValid(value, "browser-1", REQUEST_ID, MAIL_ID, now + lifetime - 1000)).toBe(true);
      expect(isMailRequestProofValid(value, "browser-1", REQUEST_ID, MAIL_ID, now + lifetime + 1000)).toBe(false);
    });

    test("can't be replaced by a proof issued for another purpose", () => {
      // a proof of another purpose, signed for this browser
      expect(isMailRequestProofValid(createIdpFlowProof("browser-1", REQUEST_ID), "browser-1", REQUEST_ID, MAIL_ID)).toBe(
        false,
      );
    });
  });

  describe("mailLinkRequestParams", () => {
    test("adds nothing without a request and leaves the browser alone", async () => {
      expect(await mailLinkRequestParams(undefined)).toBe("");
      expect(getOrSetBindingId).not.toHaveBeenCalled();
      expect(setBrowserCookie).not.toHaveBeenCalled();
    });

    test("adds only a short mail ID to the link, the request and the proof stay in the browser", async () => {
      const link = await mailLinkRequestParams("oidc_1&code=injected");

      expect(link).toMatch(/^&mailId=[A-Za-z0-9_-]{12}$/);
      expect(setBrowserCookie).toHaveBeenCalledWith(
        MAIL_REQUESTS_COOKIE,
        expect.any(String),
        MAIL_REQUEST_PROOF_MAX_AGE_SECONDS,
      );

      const [[requestId, mailId, proof]] = storedRequests();
      expect(requestId).toBe("oidc_1&code=injected");
      expect(link.endsWith(`&mailId=${mailId}`)).toBe(true);
      expect(isMailRequestProofValid(proof, "browser-1", "oidc_1&code=injected", mailId)).toBe(true);
    });

    test("gives every mail its own ID and keeps earlier mails of the same request", async () => {
      const first = await sendMail(REQUEST_ID);
      const second = await sendMail(REQUEST_ID);

      expect(first.mailId).not.toBe(second.mailId);
      expect(storedRequests().map(([, mailId]) => mailId)).toEqual([second.mailId, first.mailId]);
    });

    test("holds a limited number of mails, newest first", async () => {
      for (let i = 0; i <= MAX_MAIL_REQUESTS; i++) {
        await mailLinkRequestParams(`oidc_${i}`);
      }

      const ids = storedRequests().map(([requestId]) => requestId);
      expect(ids).toHaveLength(MAX_MAIL_REQUESTS);
      expect(ids[0]).toBe(`oidc_${MAX_MAIL_REQUESTS}`);
      expect(ids).not.toContain("oidc_0");
    });

    test("drops entries that are not valid for this browser", async () => {
      jar[MAIL_REQUESTS_COOKIE] = JSON.stringify([
        ["oidc_other_browser", MAIL_ID, createMailRequestProof("browser-2", "oidc_other_browser", MAIL_ID)],
        ["oidc_forged", MAIL_ID, "v1.9999999999.forged"],
        ["oidc_old_format", "v1.9999999999.proof"],
        "not-an-entry",
      ]);

      await mailLinkRequestParams(REQUEST_ID);

      expect(storedRequests().map(([requestId]) => requestId)).toEqual([REQUEST_ID]);
    });

    test("sends the link without the request where no browser can be bound", async () => {
      vi.mocked(setBrowserCookie).mockRejectedValue(new Error("Cookies can only be modified in a Server Action"));

      expect(await mailLinkRequestParams(REQUEST_ID)).toBe("");
    });

    test("sends the link without a request of unreasonable length", async () => {
      expect(await mailLinkRequestParams("oidc_" + "1".repeat(200))).toBe("");
      expect(setBrowserCookie).not.toHaveBeenCalled();
    });
  });

  describe("resolveMailLinkRequestId", () => {
    const code = "ABC123";

    test("keeps the request of a mail link in the browser that asked for the mail", async () => {
      const link = await sendMail(REQUEST_ID);

      expect(await resolveMailLinkRequestId({ code, ...link })).toBe(REQUEST_ID);
    });

    test("keeps the request of an earlier mail after another one was sent for it", async () => {
      const first = await sendMail(REQUEST_ID);
      await sendMail(REQUEST_ID);

      expect(await resolveMailLinkRequestId({ code, ...first })).toBe(REQUEST_ID);
    });

    test("keeps the request each mail was sent for", async () => {
      const first = await sendMail(REQUEST_ID);
      const second = await sendMail("oidc_V2_456");

      expect(await resolveMailLinkRequestId({ code, ...first })).toBe(REQUEST_ID);
      expect(await resolveMailLinkRequestId({ code, ...second })).toBe("oidc_V2_456");
    });

    test("finds the request by the mail ID alone", async () => {
      jar[MAIL_REQUESTS_COOKIE] = JSON.stringify([
        [REQUEST_ID, MAIL_ID, createMailRequestProof("browser-1", REQUEST_ID, MAIL_ID)],
      ]);

      expect(await resolveMailLinkRequestId({ code, requestId: undefined, mailId: MAIL_ID })).toBe(REQUEST_ID);
    });

    test("drops the request of a mail link that carries an empty one", async () => {
      const link = await sendMail(REQUEST_ID);

      expect(await resolveMailLinkRequestId({ code, ...link, requestId: "" })).toBeUndefined();
    });

    // links sent by v4.23.2 carry the request as well
    test("keeps the request of a mail link that also carries it", async () => {
      const link = await sendMail(REQUEST_ID);

      expect(await resolveMailLinkRequestId({ code, ...link, requestId: REQUEST_ID })).toBe(REQUEST_ID);
    });

    test("drops the request of a mail that was asked for in another browser", async () => {
      useBrowser("attacker");
      const link = await sendMail(REQUEST_ID);

      // a browser that never asked for a mail
      useBrowser(undefined);
      expect(await resolveMailLinkRequestId({ code, ...link })).toBeUndefined();
    });

    // the request alone must not be enough: a browser can be made to ask for a mail with a foreign
    // request, for example by a link to /otp/email, which sends a mail when it is opened
    test("drops the request of another browser's mail, even if this browser asked for a mail with the same request", async () => {
      await sendMail(REQUEST_ID);

      useBrowser("attacker");
      const attackerLink = await sendMail(REQUEST_ID);

      useBrowser("browser-1");
      expect(await resolveMailLinkRequestId({ code, ...attackerLink })).toBeUndefined();
      expect(await resolveMailLinkRequestId({ code, ...attackerLink, requestId: REQUEST_ID })).toBeUndefined();
    });

    test("drops the request of a mail link without a mail ID", async () => {
      await sendMail(REQUEST_ID);

      expect(await resolveMailLinkRequestId({ code, requestId: REQUEST_ID, mailId: undefined })).toBeUndefined();
    });

    test("drops the request when the cookie was copied from another browser", async () => {
      const link = await sendMail(REQUEST_ID);
      const copied = jar[MAIL_REQUESTS_COOKIE];

      useBrowser("browser-2");
      jar[MAIL_REQUESTS_COOKIE] = copied;

      expect(await resolveMailLinkRequestId({ code, ...link })).toBeUndefined();
    });

    test("drops a request the mail was not sent for", async () => {
      const link = await sendMail(REQUEST_ID);

      expect(await resolveMailLinkRequestId({ code, requestId: "oidc_V2_456", mailId: link.mailId })).toBeUndefined();
    });

    test("drops a request whose entry carries the proof of another request", async () => {
      jar[MAIL_REQUESTS_COOKIE] = JSON.stringify([
        ["oidc_V2_456", MAIL_ID, createMailRequestProof("browser-1", REQUEST_ID, MAIL_ID)],
      ]);

      expect(await resolveMailLinkRequestId({ code, requestId: "oidc_V2_456", mailId: MAIL_ID })).toBeUndefined();
    });

    test("drops the request of a mail link once the proof has expired", async () => {
      vi.useFakeTimers();
      const link = await sendMail(REQUEST_ID);

      vi.advanceTimersByTime((MAIL_REQUEST_PROOF_MAX_AGE_SECONDS + 1) * 1000);

      expect(await resolveMailLinkRequestId({ code, ...link })).toBeUndefined();
    });

    test("drops the request of a mail link with a malformed cookie", async () => {
      jar[MAIL_REQUESTS_COOKIE] = "not-json";

      expect(await resolveMailLinkRequestId({ code, requestId: REQUEST_ID, mailId: MAIL_ID })).toBeUndefined();
    });

    test("keeps the request of the flow of this browser, which arrives without a code", async () => {
      expect(await resolveMailLinkRequestId({ code: undefined, requestId: REQUEST_ID, mailId: undefined })).toBe(REQUEST_ID);
      expect(getBindingIdCookie).not.toHaveBeenCalled();
    });

    test("has nothing to resolve for a mail sent without a request", async () => {
      expect(await resolveMailLinkRequestId({ code, requestId: undefined, mailId: undefined })).toBeUndefined();
    });
  });
});

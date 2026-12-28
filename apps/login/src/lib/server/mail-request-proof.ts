import "server-only";

import { getBindingIdCookie, getOrSetBindingId, setBrowserCookie } from "@/lib/server/fingerprint";
import { createLogger } from "@/lib/server/logger";
import { createSignedProof, isSignedProofValid } from "@/lib/server/signed-proof";
import { randomBytes } from "crypto";
import { cookies } from "next/headers";

const logger = createLogger("mail-request-proof");

// Covers the default lifetime of the password reset and e-mail verification codes. The login can't
// read the configured lifetimes; a link opened later still works, but continues without the request.
export const MAIL_REQUEST_PROOF_MAX_AGE_SECONDS = 3600; // 1 hour

// Lists the mails this browser asked for that carry a request, each with its proof (see
// rememberMailRequest). The proofs stay in the browser instead of travelling in the mail link: the
// API limits a link template to 200 characters, and a proof is only ever valid in the browser that
// holds it anyway. The link only carries the short random ID of the mail, not even the request: with
// both, the template exceeds the limit on long hostnames.
export const MAIL_REQUESTS_COOKIE = "mailRequests";
export const MAX_MAIL_REQUESTS = 10;
const MAX_REQUEST_ID_LENGTH = 200;
const MAIL_ID_BYTES = 9; // 12 characters in the link

// [requestId, mailId, proof], newest first
type MailRequest = [requestId: string, mailId: string, proof: string];

/**
 * Creates the proof that this browser asked for the mail that carries the OIDC or SAML request. It
 * binds the request to that one mail and to the browser that asked for it (its binding id cookie):
 * anyone can start a request and make the login send a genuine mail carrying its ID, and finishing
 * it hands the sign-in of whoever opens the link to whoever started the request.
 *
 * The mail ID is part of the proof, because the request alone is not enough: a browser can be made
 * to ask for a mail with a foreign request (a page that sends one when it is opened), and must then
 * not accept another mail with the same request that somebody else asked for.
 */
export function createMailRequestProof(
  bindingId: string,
  requestId: string,
  mailId: string,
  now: number = Date.now(),
): string {
  return createSignedProof("mail-request", [bindingId, requestId, mailId], MAIL_REQUEST_PROOF_MAX_AGE_SECONDS, now);
}

export function isMailRequestProofValid(
  value: string | undefined,
  bindingId: string | undefined,
  requestId: string | undefined,
  mailId: string | undefined,
  now: number = Date.now(),
): boolean {
  return isSignedProofValid("mail-request", value, [bindingId, requestId, mailId], now);
}

function parse(value: string | undefined): MailRequest[] {
  if (!value) {
    return [];
  }

  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed)) {
      return [];
    }

    return parsed.filter(
      (entry): entry is MailRequest =>
        Array.isArray(entry) && entry.length === 3 && entry.every((field) => typeof field === "string"),
    );
  } catch {
    return [];
  }
}

/**
 * Remembers in this browser that it asked for a mail carrying the request, and returns the ID of
 * that mail. Entries that are no longer valid for this browser (expired, or not signed for its
 * binding id) are dropped.
 */
async function rememberMailRequest(requestId: string): Promise<string> {
  const bindingId = await getOrSetBindingId();
  const cookiesList = await cookies();
  const mailId = randomBytes(MAIL_ID_BYTES).toString("base64url");

  // earlier mails with the same request stay valid: the user may open any of them
  const others = parse(cookiesList.get(MAIL_REQUESTS_COOKIE)?.value).filter(([otherRequestId, otherMailId, proof]) =>
    isMailRequestProofValid(proof, bindingId, otherRequestId, otherMailId),
  );
  const requests = [[requestId, mailId, createMailRequestProof(bindingId, requestId, mailId)] as MailRequest]
    .concat(others)
    .slice(0, MAX_MAIL_REQUESTS);

  await setBrowserCookie(MAIL_REQUESTS_COOKIE, JSON.stringify(requests), MAIL_REQUEST_PROOF_MAX_AGE_SECONDS);

  return mailId;
}

/**
 * The query parameter that stands for the request in a mail link: `&mailId=…`, or nothing without a
 * request. The link does not carry the request itself, resolveMailLinkRequestId looks it up in the
 * browser. Every mail the login sends for a flow with a request must use this: it remembers the mail
 * in the browser that asks for it, the only one that may continue with the request.
 */
export async function mailLinkRequestParams(requestId: string | undefined): Promise<string> {
  if (!requestId || requestId.length > MAX_REQUEST_ID_LENGTH) {
    return "";
  }

  let mailId: string;
  try {
    mailId = await rememberMailRequest(requestId);
  } catch (error) {
    // No browser to bind to (the cookies can't be written here): the link then carries no request.
    logger.warn("Could not bind the mail link to this browser, the link is sent without the request", { error });
    return "";
  }

  return `&mailId=${mailId}`;
}

/**
 * The request a page may continue with. A page opened with a code was reached from a mail link, and
 * only continues with the request this browser remembers for that very mail. Without a code the page was
 * reached from within the login flow of this browser, and the request is kept as it is.
 *
 * Links sent by v4.23.2 also carry the request, which then has to match the remembered one.
 *
 * Must be called by every page a mail link points to, before the request is used or rendered.
 */
export async function resolveMailLinkRequestId({
  code,
  requestId,
  mailId,
}: {
  code: string | undefined;
  requestId: string | undefined;
  mailId: string | undefined;
}): Promise<string | undefined> {
  if (!code) {
    return requestId;
  }
  if (!mailId) {
    if (requestId) {
      logger.warn("This mail link carries a request without a mail ID, continuing without the request", { requestId });
    }
    return undefined;
  }

  // read only: a page render can't write cookies, and a browser without a binding id never asked for a mail
  const bindingId = (await getBindingIdCookie())?.value;
  const cookiesList = await cookies();

  const remembered = parse(cookiesList.get(MAIL_REQUESTS_COOKIE)?.value).find(
    ([otherRequestId, otherMailId, proof]) =>
      otherMailId === mailId &&
      (requestId === undefined || otherRequestId === requestId) &&
      isMailRequestProofValid(proof, bindingId, otherRequestId, mailId),
  );

  if (!remembered) {
    logger.warn("This mail was not requested in this browser, continuing without the request", { mailId, requestId });
    return undefined;
  }

  return remembered[0];
}

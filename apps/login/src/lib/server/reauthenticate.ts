import "server-only";

import { sendLoginname } from "@/lib/actions/loginname";
import { getPendingPasswordChange, getPendingSecondFactor } from "@/lib/server/session";
import { ServiceConfig } from "@/lib/server/zitadel";
import { timestampDate } from "@zitadel/client";
import { Session } from "@zitadel/proto/zitadel/session/v2/session_pb";

/**
 * Resolves the next authentication step for the user of an invalid session.
 * Returns undefined if no step could be resolved: the session must then never be used
 * to complete an OIDC, SAML or device authorization request.
 */
export async function reauthenticate(
  serviceConfig: ServiceConfig,
  session: Session,
  requestId?: string,
): Promise<{ redirect: string } | { samlData: { url: string; fields: Record<string, string> } } | undefined> {
  if (!session.factors?.user) {
    return undefined;
  }

  // Continue on this session if only its second factor is missing. Going through the login name would
  // create a new session that replaces it, and the first factor the user already verified would be lost.
  // This comes before the password change, which is only asked for after the second factor.
  const secondFactor = await getPendingSecondFactor({ serviceConfig, session, requestId });
  if (secondFactor) {
    return secondFactor;
  }

  // A session that must not complete a flow because of a pending password change (see
  // getPendingPasswordChange) goes straight to /password/change, which asks for the current and the
  // new password on this session. Going through the login name instead could lead to /passkey: with
  // "ignore unknown usernames" the passkey check is added to this session, which still has the
  // password check, and the user would be sent back here. An expired session can no longer be
  // updated and takes the regular path below.
  const expired = !!session.expirationDate && timestampDate(session.expirationDate).getTime() <= Date.now();
  if (!expired) {
    const passwordChange = await getPendingPasswordChange({ serviceConfig, session, requestId });
    if (passwordChange) {
      return passwordChange;
    }
  }

  // TODO: if the session was authenticated with an IDP intent, send the user directly back to that IDP.
  // Not possible yet, as the session's intent factor does not expose which IDP was used.
  const res = await sendLoginname({
    loginName: session.factors.user.loginName,
    organization: session.factors.user.organizationId,
    requestId,
  });

  if (res && "redirect" in res && res.redirect) {
    return { redirect: res.redirect };
  }

  if (res && "samlData" in res && res.samlData) {
    return { samlData: res.samlData };
  }

  return undefined;
}

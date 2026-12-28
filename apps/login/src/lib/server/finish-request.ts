import "server-only";

import { isSafeRedirectUri } from "@/lib/client-utils";
import { createLogger } from "@/lib/server/logger";
import { createCallback, createResponse, getLoginSettings, ServiceConfig } from "@/lib/server/zitadel";
import { create } from "@zitadel/client";
import { CreateCallbackRequestSchema, SessionSchema } from "@zitadel/proto/zitadel/oidc/v2/oidc_service_pb";
import { CreateResponseRequestSchema } from "@zitadel/proto/zitadel/saml/v2/saml_service_pb";
import { Session } from "@zitadel/proto/zitadel/session/v2/session_pb";

const logger = createLogger("finish-request");

// The only module that may finish an OIDC or SAML request (createCallback / createResponse, enforced
// by ESLint). Finishing a request hands the session of this browser to whoever started the request,
// so every way to finish one stays in a single place. A request from a mail link is only kept in
// the browser that asked for the mail, see mail-request-proof.ts.

type SessionToken = { sessionId: string; sessionToken: string };

/** Finishes the OIDC auth request with the session. */
export async function finishOIDCRequest({
  serviceConfig,
  authRequestId,
  session,
}: {
  serviceConfig: ServiceConfig;
  authRequestId: string;
  session: SessionToken;
}) {
  return createCallback({
    serviceConfig,
    req: create(CreateCallbackRequestSchema, {
      authRequestId,
      callbackKind: { case: "session", value: create(SessionSchema, session) },
    }),
  });
}

/** Finishes the SAML request with the session. */
export async function finishSAMLRequest({
  serviceConfig,
  samlRequestId,
  session,
}: {
  serviceConfig: ServiceConfig;
  samlRequestId: string;
  session: SessionToken;
}) {
  return createResponse({
    serviceConfig,
    req: create(CreateResponseRequestSchema, {
      samlRequestId,
      responseKind: { case: "session", value: session },
    }),
  });
}

/**
 * Where a signed-in user ends up when a request can't be finished (it was already used): the
 * default redirect of the organization or the signed-in page, as if the login had been opened
 * without a request.
 */
export async function redirectWithoutRequest(serviceConfig: ServiceConfig, session: Session): Promise<{ redirect: string }> {
  const user = session.factors?.user;
  const loginSettings = await getLoginSettings({ serviceConfig, organization: user?.organizationId });

  if (loginSettings?.defaultRedirectUri && isSafeRedirectUri(loginSettings.defaultRedirectUri)) {
    return { redirect: loginSettings.defaultRedirectUri };
  } else if (loginSettings?.defaultRedirectUri) {
    logger.warn("Unsafe defaultRedirectUri prevented", { defaultRedirectUri: loginSettings.defaultRedirectUri });
  }

  const params = new URLSearchParams();
  if (user?.loginName) {
    params.append("loginName", user.loginName);
  }
  if (user?.organizationId) {
    params.append("organization", user.organizationId);
  }
  return { redirect: "/signedin?" + params.toString() };
}

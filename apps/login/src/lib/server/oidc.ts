import "server-only";

import { isSafeRedirectUri } from "@/lib/client-utils";
import { getAuthorizationErrorMessage } from "@/lib/server/authorization-error";
import { Cookie } from "@/lib/server/cookies";
import { finishOIDCRequest, redirectWithoutRequest } from "@/lib/server/finish-request";
import { isClassifiedError } from "@/lib/server/grpc/interceptors/error-classification";
import { passwordChangeRedirect } from "@/lib/server/password-change";
import { reauthenticate } from "@/lib/server/reauthenticate";
import { getSessionValidity } from "@/lib/server/session";
import { ServiceConfig } from "@/lib/server/zitadel";
import { Code } from "@zitadel/client";
import { Session } from "@zitadel/proto/zitadel/session/v2/session_pb";

type LoginWithOIDCAndSession = {
  serviceConfig: ServiceConfig;
  authRequest: string;
  sessionId: string;
  sessions: Session[];
  sessionCookies: Cookie[];
};
export async function loginWithOIDCAndSession({
  serviceConfig,
  authRequest,
  sessionId,
  sessions,
  sessionCookies,
}: LoginWithOIDCAndSession): Promise<
  { error: string } | { redirect: string } | { samlData: { url: string; fields: Record<string, string> } }
> {
  const selectedSession = sessions.find((s) => s.id === sessionId);

  if (selectedSession && selectedSession.id) {
    const validity = await getSessionValidity({ serviceConfig, session: selectedSession });
    const isValid = validity.valid;

    console.log("Session is valid:", isValid);

    if (!isValid) {
      // An invalid session (e.g. no verified factor, MFA missing or expired) must never be
      // linked to the auth request. Send the user to re-authenticate, or fail closed.
      if (!validity.valid && validity.passwordChange) {
        // the session passed every check but the required password change: ask for it now
        return passwordChangeRedirect(selectedSession, undefined, `oidc_${authRequest}`);
      }
      return (
        (await reauthenticate(serviceConfig, selectedSession, `oidc_${authRequest}`)) ?? {
          error: "Session not found or invalid",
        }
      );
    }

    const cookie = sessionCookies.find((cookie) => cookie.id === selectedSession?.id);

    if (cookie && cookie.id && cookie.token) {
      const session = {
        sessionId: cookie?.id,
        sessionToken: cookie?.token,
      };

      try {
        const { callbackUrl } = await finishOIDCRequest({ serviceConfig, authRequestId: authRequest, session });
        if (callbackUrl) {
          if (!isSafeRedirectUri(callbackUrl)) {
            console.warn("loginWithOIDCAndSession: Blocked unsafe OIDC callback URL:", callbackUrl);
            return { error: "Unsafe redirect URI was blocked" };
          }
          return { redirect: callbackUrl };
        } else {
          return { error: "An error occurred!" };
        }
      } catch (error: unknown) {
        // handle already handled gracefully as these could come up if old emails with requestId are used (reset password, register emails etc.)
        console.error(error);
        if (isClassifiedError(error) && error.code === Code.FailedPrecondition) {
          return redirectWithoutRequest(serviceConfig, selectedSession);
        } else {
          const authorizationError = await getAuthorizationErrorMessage(error);
          return { error: authorizationError ?? "Unknown error occurred" };
        }
      }
    }
  }

  // If no session found or no valid cookie, return error
  return { error: "Session not found or invalid" };
}

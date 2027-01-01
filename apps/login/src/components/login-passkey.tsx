"use client";

import { coerceToArrayBuffer, coerceToBase64Url } from "@/helpers/base64";
import { sendPasskey } from "@/lib/actions/passkeys";
import { updateOrCreateSession } from "@/lib/actions/session";
import { handleServerActionResponse, isExternalUrl } from "@/lib/client-utils";
import { useSettledAction } from "@/lib/settled-action";
import { useWebAuthnCeremony } from "@/lib/webauthn-ceremony";
import { create, JsonObject } from "@zitadel/client";
import { RequestChallengesSchema, UserVerificationRequirement } from "@zitadel/proto/zitadel/session/v2/challenge_pb";
import { Checks } from "@zitadel/proto/zitadel/session/v2/session_service_pb";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Alert } from "./alert";
import { BackButton } from "./back-button";
import { Button, ButtonVariants } from "./button";
import { RestartSignIn } from "./restart-sign-in";
import { Spinner } from "./spinner";
import { Translated } from "./translated";

// How long Continue stays disabled after an external redirect that may not unload the page.
const EXTERNAL_REDIRECT_RELEASE_MS = 5000;

// Shows an error of the running ceremony; sessionLost offers to restart the sign-in.
type ReportError = (message: string, sessionLost?: boolean) => void;

// either loginName or sessionId must be provided
type Props = {
  loginName?: string;
  sessionId?: string;
  requestId?: string;
  altPassword: boolean;
  login?: boolean;
  organization?: string;
};

export function LoginPasskey({ loginName, sessionId, requestId, altPassword, organization, login = true }: Props) {
  const [error, setError] = useState<string>("");
  // the session of this step is gone, retrying cannot succeed
  const [sessionLost, setSessionLost] = useState<boolean>(false);
  const t = useTranslations("passkey");
  const router = useRouter();
  const runAction = useSettledAction();

  // The challenge request, navigator.credentials.get and the verification run as one ceremony,
  // one at a time. The page starts it on mount, so Continue starts disabled.
  const {
    running: loading,
    start: runCeremony,
    abort: abortCeremony,
    releaseAfter,
  } = useWebAuthnCeremony(
    async ({ signal, isCurrent }) => {
      setError("");
      setSessionLost(false);

      // Ignored once this ceremony was aborted or replaced.
      const report: ReportError = (message, sessionLost = false) => {
        if (isCurrent()) {
          setError(message);
          setSessionLost(sessionLost);
        }
      };

      const publicKey = await requestChallenge(report);
      if (!publicKey || !isCurrent()) {
        return false;
      }

      const credential = await getCredential(publicKey, signal, report);
      if (!credential || !isCurrent()) {
        return false;
      }

      return submitLogin(credential, isCurrent, report);
    },
    { autoStart: true },
  );

  async function requestChallenge(report: ReportError): Promise<any> {
    // Called directly, without waiting for the page update: no navigation follows, and the
    // passkey prompt that does must open while the user's activation (Continue) still holds.
    const sessionResponse = await updateOrCreateSession({
      loginName,
      sessionId,
      organization,
      challenges: create(RequestChallengesSchema, {
        webAuthN: {
          domain: "",
          userVerificationRequirement: login
            ? UserVerificationRequirement.REQUIRED
            : UserVerificationRequirement.DISCOURAGED,
        },
      }),
      requestId,
    }).catch((error) => {
      console.error(error);
      return undefined;
    });

    if (sessionResponse && "error" in sessionResponse && sessionResponse.error) {
      report(sessionResponse.error, "sessionLost" in sessionResponse);
      return undefined;
    }

    const publicKey = sessionResponse?.challenges?.webAuthN?.publicKeyCredentialRequestOptions?.publicKey;

    if (!publicKey) {
      report(t("verify.errors.couldNotRequestChallenge"));
      return undefined;
    }

    return publicKey;
  }

  async function getCredential(publicKey: any, signal: AbortSignal, report: ReportError): Promise<JsonObject | undefined> {
    try {
      publicKey.challenge = coerceToArrayBuffer(publicKey.challenge, "publicKey.challenge");
      publicKey.allowCredentials.map((listItem: any) => {
        listItem.id = coerceToArrayBuffer(listItem.id, "publicKey.allowCredentials.id");
      });

      const assertedCredential: any = await navigator.credentials.get({
        publicKey,
        signal,
      });

      if (!assertedCredential) {
        report(t("verify.errors.couldNotRetrievePasskey"));
        return undefined;
      }

      const authData = new Uint8Array(assertedCredential.response.authenticatorData);
      const clientDataJSON = new Uint8Array(assertedCredential.response.clientDataJSON);
      const rawId = new Uint8Array(assertedCredential.rawId);
      const sig = new Uint8Array(assertedCredential.response.signature);
      const userHandle = new Uint8Array(assertedCredential.response.userHandle);
      return {
        id: assertedCredential.id,
        rawId: coerceToBase64Url(rawId, "rawId"),
        type: assertedCredential.type,
        response: {
          authenticatorData: coerceToBase64Url(authData, "authData"),
          clientDataJSON: coerceToBase64Url(clientDataJSON, "clientDataJSON"),
          signature: coerceToBase64Url(sig, "sig"),
          userHandle: coerceToBase64Url(userHandle, "userHandle"),
        },
      };
    } catch (error: any) {
      // Handle passkey cancellation or errors
      if (error?.name === "NotAllowedError") {
        report(t("verify.errors.verificationCancelled"));
      } else {
        report(t("verify.errors.verificationFailed"));
      }
      console.error("Passkey verification error:", error);
      return undefined;
    }
  }

  // Returns true when the page is navigating away (redirect or SAML post).
  async function submitLogin(data: JsonObject, isCurrent: () => boolean, report: ReportError): Promise<boolean> {
    try {
      const response = await runAction(() =>
        sendPasskey({
          loginName,
          sessionId,
          organization,
          checks: {
            webAuthN: { credentialAssertionData: data },
          } as Checks,
          requestId,
        }),
      );

      // The user left for another step while the assertion was being verified.
      if (!isCurrent()) {
        return false;
      }

      let failed = false;
      const handled = handleServerActionResponse(response, router, (message) => {
        failed = true;
        report(message, !!response && "sessionLost" in response);
      });

      if (!handled) {
        report(t(response ? "verify.errors.noRedirectProvided" : "verify.errors.noResponseReceived"));
        return false;
      }

      if (failed) {
        return false;
      }

      // A custom-scheme or other external redirect (a native app's callback) may open
      // another app and leave this page in place, so make Continue usable again later.
      if (response && "redirect" in response && response.redirect && isExternalUrl(response.redirect)) {
        releaseAfter(EXTERNAL_REDIRECT_RELEASE_MS);
      }

      return true;
    } catch {
      report(t("verify.errors.couldNotVerifyPasskey"));
      return false;
    }
  }

  return (
    <div className="w-full">
      {error && (
        <div className="py-4">
          <Alert>{error}</Alert>
          {sessionLost && <RestartSignIn loginName={loginName} organization={organization} requestId={requestId} />}
        </div>
      )}
      <div className="mt-8 flex w-full flex-row items-center">
        {altPassword ? (
          <Button
            type="button"
            variant={ButtonVariants.Secondary}
            onClick={() => {
              // Close the open passkey prompt now, not only once the next page unmounts this one.
              abortCeremony();
              const params = new URLSearchParams();

              if (loginName) {
                params.append("loginName", loginName);
              }

              if (sessionId) {
                params.append("sessionId", sessionId);
              }

              if (requestId) {
                params.append("requestId", requestId);
              }

              if (organization) {
                params.append("organization", organization);
              }

              return router.push(
                "/password?" + params, // alt is set because password is requested as alternative auth method, so passkey prompt can be escaped
              );
            }}
            data-testid="password-button"
          >
            <Translated i18nKey="verify.usePassword" namespace="passkey" />
          </Button>
        ) : (
          <BackButton />
        )}

        <span className="flex-grow"></span>
        <Button
          type="submit"
          className="self-end"
          variant={ButtonVariants.Primary}
          disabled={loading}
          onClick={() => {
            runCeremony();
          }}
          data-testid="submit-button"
        >
          {loading && <Spinner className="mr-2 h-5 w-5" />} <Translated i18nKey="verify.submit" namespace="passkey" />
        </Button>
      </div>
    </div>
  );
}

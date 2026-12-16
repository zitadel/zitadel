"use client";

import { coerceToArrayBuffer, coerceToBase64Url } from "@/helpers/base64";
import { registerPasskeyLink, verifyPasskeyRegistration } from "@/lib/actions/passkeys";
import { useWebAuthnCeremony } from "@/lib/webauthn-ceremony";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Alert } from "./alert";
import { BackButton } from "./back-button";
import { Button, ButtonVariants } from "./button";
import { Spinner } from "./spinner";
import { Translated } from "./translated";

type Props = {
  sessionId?: string;
  userId?: string;
  isPrompt: boolean;
  requestId?: string;
  organization?: string;
  code?: string;
  codeId?: string;
  loginName?: string;
};

// A started registration: the passkey to verify and the options for navigator.credentials.create.
type Registration = { passkeyId: string; options: CredentialCreationOptions };

// The registrations started with an emailed code, by user and code ID. The server uses up the
// code when a registration starts, before the passkey prompt, so a second registration with the
// same code fails. Later ceremonies (Continue after a cancelled or refused prompt) and later mounts
// of the page in the same document reuse the first one. Module scope, not a ref: the page can
// remount, for example when React recovers from a hydration error.
const codeRegistrations = new Map<string, Promise<Registration | { error: string }>>();

// Shows an error of the running ceremony.
type ReportError = (message: string) => void;

export function RegisterPasskey({
  sessionId,
  userId,
  isPrompt,
  organization,
  requestId,
  code,
  codeId,
  loginName: initialLoginName,
}: Props) {
  // An emailed registration code authorizes the registration by itself, so it takes precedence
  // over a session that may be in the browser: that session might not be allowed to add an
  // authenticator (e.g. it only passed the password of a user with a second factor), or might
  // belong to another user.
  const useCode = !!(userId && code && codeId);

  const [error, setError] = useState<string>("");

  const t = useTranslations("passkey");
  const router = useRouter();

  // The registration, navigator.credentials.create and the verification run as one ceremony,
  // one at a time. It starts only on Continue, also with an emailed code: a ceremony started on
  // mount would spend the code again whenever the page mounts again or reloads, and Safari can
  // refuse a passkey prompt that no tap started.
  const {
    running: loading,
    start: runCeremony,
    abort: abortCeremony,
  } = useWebAuthnCeremony(
    async ({ signal, isCurrent }) => {
      setError("");

      // Ignored once this ceremony was aborted or replaced.
      const report: ReportError = (message) => {
        if (isCurrent()) {
          setError(message);
        }
      };

      // Require either sessionId or userId
      if (!sessionId && !userId) {
        report("Missing session or user information");
        return false;
      }

      const registration = await startRegistration(report);
      if (!registration || !isCurrent()) {
        return false;
      }

      const credential = await createCredential(registration.options, signal, report);
      if (!credential || !isCurrent()) {
        return false;
      }

      return submitVerification(registration.passkeyId, credential, isCurrent, report);
    },
    { autoStart: false },
  );

  function continueAndLogin(loginName?: string) {
    const params = new URLSearchParams();

    if (organization) {
      params.set("organization", organization);
    }

    if (requestId) {
      params.set("requestId", requestId);
    }

    // in the emailed code flow, the sign-in continues with the code's user, not with the session
    if (sessionId && !useCode) {
      params.set("sessionId", sessionId);
    }

    if (userId) {
      params.set("userId", userId);
    }

    if (loginName ?? initialLoginName) {
      params.set("loginName", loginName ?? initialLoginName ?? "");
    }

    router.push("/passkey?" + params);
  }

  async function startRegistration(report: ReportError): Promise<Registration | undefined> {
    let result: Registration | { error: string };

    if (useCode) {
      const key = `${userId}:${codeId}`;
      let registration = codeRegistrations.get(key);
      if (!registration) {
        registration = requestRegistration({ userId: userId!, code: code!, codeId: codeId! });
        codeRegistrations.set(key, registration);
      }
      result = await registration;
      // A failed registration may not have used up the code, so let Continue try again.
      if ("error" in result) {
        codeRegistrations.delete(key);
      }
    } else if (sessionId) {
      result = await requestRegistration({ sessionId });
    } else {
      result = { error: "Missing code for user-based registration" };
    }

    if ("error" in result) {
      report(result.error);
      return undefined;
    }

    return result;
  }

  async function requestRegistration(
    command: { sessionId: string } | { userId: string; code: string; codeId: string },
  ): Promise<Registration | { error: string }> {
    let resp;
    try {
      resp = await registerPasskeyLink(command);
    } catch (error) {
      console.error("Passkey registration error:", error);
      // a used or expired emailed code comes back as an error result (set.errors.linkInvalid)
      return { error: t("set.errors.couldNotRegister") };
    }

    if (resp && "error" in resp && resp.error) {
      return { error: resp.error };
    }

    if (!resp || !("passkeyId" in resp)) {
      return { error: t("set.errors.couldNotRegister") };
    }

    const options = resp.publicKeyCredentialCreationOptions as CredentialCreationOptions | undefined;
    if (!options?.publicKey) {
      return { error: t("set.errors.couldNotRegister") };
    }

    return { passkeyId: resp.passkeyId, options };
  }

  async function createCredential(
    options: CredentialCreationOptions,
    signal: AbortSignal,
    report: ReportError,
  ): Promise<Record<string, unknown> | undefined> {
    try {
      // A copy: a later ceremony may reuse the options of the code's registration.
      const publicKey: any = structuredClone(options.publicKey);

      publicKey.challenge = coerceToArrayBuffer(publicKey.challenge, "challenge");
      publicKey.user.id = coerceToArrayBuffer(publicKey.user.id, "userid");
      if (publicKey.excludeCredentials) {
        publicKey.excludeCredentials.map((cred: any) => {
          cred.id = coerceToArrayBuffer(cred.id as string, "excludeCredentials.id");
          return cred;
        });
      }

      const credentials: any = await navigator.credentials.create({ publicKey, signal });

      if (
        !credentials ||
        !credentials.response?.attestationObject ||
        !credentials.response?.clientDataJSON ||
        !credentials.rawId
      ) {
        report(t("set.errors.registrationFailed"));
        return undefined;
      }

      return {
        id: credentials.id,
        rawId: coerceToBase64Url(credentials.rawId, "rawId"),
        type: credentials.type,
        response: {
          attestationObject: coerceToBase64Url(credentials.response.attestationObject, "attestationObject"),
          clientDataJSON: coerceToBase64Url(credentials.response.clientDataJSON, "clientDataJSON"),
        },
      };
    } catch (error: any) {
      if (error?.name === "NotAllowedError") {
        // the user dismissed the prompt, or the browser refused to open it (e.g. Safari without a tap)
        report(t("set.errors.registrationCancelled"));
      } else if (error?.name === "InvalidStateError") {
        // the authenticator already holds one of the user's passkeys (excludeCredentials)
        report(t("set.errors.alreadyRegistered"));
      } else {
        report(t("set.errors.registrationFailed"));
      }
      console.error("Passkey registration error:", error);
      return undefined;
    }
  }

  // Returns true when the page is navigating away to the sign-in.
  async function submitVerification(
    passkeyId: string,
    publicKeyCredential: Record<string, unknown>,
    isCurrent: () => boolean,
    report: ReportError,
  ): Promise<boolean> {
    let response;
    try {
      response = await verifyPasskeyRegistration({
        passkeyId,
        passkeyName: "",
        publicKeyCredential,
        sessionId: useCode ? undefined : sessionId,
        userId,
      });
    } catch {
      report(t("set.errors.couldNotVerify"));
      return false;
    }

    // The user left the page while the passkey was being verified.
    if (!isCurrent()) {
      return false;
    }

    if (!response) {
      report(t("set.errors.couldNotVerify"));
      return false;
    }

    if ("error" in response && response.error) {
      report(response.error);
      return false;
    }

    continueAndLogin("loginName" in response ? response.loginName : undefined);
    return true;
  }

  return (
    <div className="w-full">
      {error && (
        <div className="py-4">
          <Alert>{error}</Alert>
        </div>
      )}

      <div className="mt-8 flex w-full flex-row items-center">
        {isPrompt ? (
          <Button
            type="button"
            variant={ButtonVariants.Secondary}
            onClick={() => {
              // Close the open passkey prompt now, not only once the next page unmounts this one.
              abortCeremony();
              continueAndLogin();
            }}
          >
            <Translated i18nKey="set.skip" namespace="passkey" />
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
          {loading && <Spinner className="mr-2 h-5 w-5" />} <Translated i18nKey="set.submit" namespace="passkey" />
        </Button>
      </div>
    </div>
  );
}

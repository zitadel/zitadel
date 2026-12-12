"use client";

import { coerceToArrayBuffer, coerceToBase64Url } from "@/helpers/base64";
import { registerPasskeyLink, verifyPasskeyRegistration } from "@/lib/actions/passkeys";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { Alert } from "./alert";
import { BackButton } from "./back-button";
import { Button, ButtonVariants } from "./button";
import { Spinner } from "./spinner";
import { Translated } from "./translated";

type Inputs = Record<string, never>;

// A registration started on the server: the passkey's ID and the options for the browser's prompt.
type Registration = { passkeyId: string; options: CredentialCreationOptions };

// Shows an error of the running ceremony.
type ReportError = (message: string) => void;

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
  const { handleSubmit, formState } = useForm<Inputs>({
    mode: "onChange",
  });

  const [error, setError] = useState<string>("");

  // With a code the page starts the passkey ceremony on mount, so Continue starts disabled.
  const [loading, setLoading] = useState<boolean>(!!code);

  const router = useRouter();

  // An emailed registration code authorizes the registration by itself, so it takes precedence
  // over a session that may be in the browser: that session might not be allowed to add an
  // authenticator (e.g. it only passed the password of a user with a second factor), or might
  // belong to another user.
  const useCode = !!(userId && code && codeId);

  // The running ceremony (registration, navigator.credentials.create, verification), or null.
  // At most one runs at a time; a ceremony whose controller is no longer current drops its
  // results. A ref, not state: two clicks can land before React commits loading=true.
  const ceremony = useRef<AbortController | null>(null);

  // The registration started on the server, kept until a credential has been sent for it.
  // After a failed or cancelled prompt, Continue opens the prompt again for this registration
  // instead of starting another one: an emailed code starts one registration only, so a
  // second one would fail and the person would need a new link.
  const registration = useRef<Promise<Registration | { error: string }> | null>(null);

  const continueAndLogin = useCallback(
    (loginName?: string) => {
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
    },
    [organization, requestId, sessionId, useCode, userId, initialLoginName, router],
  );

  useEffect(() => {
    if (code) {
      runCeremony();
    }

    // Leaving the page any way (Skip, Back, navigation) aborts the ceremony.
    // Under strict mode the first run is aborted here, and the second one reuses its registration.
    return () => {
      abortCeremony();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function runCeremony() {
    if (ceremony.current) {
      return;
    }

    // Require either sessionId or userId
    if (!sessionId && !userId) {
      setError("Missing session or user information");
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    ceremony.current = controller;
    setError("");
    setLoading(true);

    const isCurrent = () => ceremony.current === controller;
    // Ignored once this ceremony was aborted or replaced.
    const report: ReportError = (message) => {
      if (isCurrent()) {
        setError(message);
      }
    };

    void (async () => {
      let navigating = false;
      try {
        const started = (registration.current ??= startRegistration());
        const result = await started;
        if (!isCurrent()) {
          return;
        }

        if ("error" in result) {
          // Nothing was registered, so the next attempt starts a new registration.
          if (registration.current === started) {
            registration.current = null;
          }
          report(result.error);
          return;
        }

        const credential = await createCredential(result.options, controller.signal, report);
        if (!credential || !isCurrent()) {
          return;
        }

        // The registration is used up once a credential has been sent for it, whatever the outcome.
        registration.current = null;
        navigating = await submitVerify(result.passkeyId, credential, isCurrent, report);
      } finally {
        // While the page navigates on to the sign-in, keep Continue disabled.
        if (isCurrent() && !navigating) {
          ceremony.current = null;
          setLoading(false);
        }
      }
    })();
  }

  function abortCeremony() {
    ceremony.current?.abort();
    ceremony.current = null;
  }

  async function startRegistration(): Promise<Registration | { error: string }> {
    let regReq;

    if (useCode) {
      regReq = { userId: userId!, code: code!, codeId: codeId! };
    } else if (sessionId) {
      regReq = { sessionId };
    } else {
      return { error: "Missing code for user-based registration" };
    }

    const resp = await registerPasskeyLink(regReq).catch(() => undefined);

    if (!resp) {
      return { error: "Could not register passkey" };
    }

    if ("error" in resp && resp.error) {
      return { error: resp.error };
    }

    if (!("passkeyId" in resp)) {
      return { error: "An error on registering passkey" };
    }

    const options: CredentialCreationOptions = (resp.publicKeyCredentialCreationOptions as CredentialCreationOptions) ?? {};

    if (!options.publicKey) {
      return { error: "An error on registering passkey" };
    }

    options.publicKey.challenge = coerceToArrayBuffer(options.publicKey.challenge, "challenge");
    options.publicKey.user.id = coerceToArrayBuffer(options.publicKey.user.id, "userid");
    if (options.publicKey.excludeCredentials) {
      options.publicKey.excludeCredentials.map((cred: any) => {
        cred.id = coerceToArrayBuffer(cred.id as string, "excludeCredentials.id");
        return cred;
      });
    }

    return { passkeyId: resp.passkeyId, options };
  }

  async function createCredential(
    options: CredentialCreationOptions,
    signal: AbortSignal,
    report: ReportError,
  ): Promise<object | undefined> {
    try {
      const credentials = await navigator.credentials.create({ ...options, signal });

      if (
        !credentials ||
        !(credentials as any).response?.attestationObject ||
        !(credentials as any).response?.clientDataJSON ||
        !(credentials as any).rawId
      ) {
        report("An error on registering passkey");
        return undefined;
      }

      const attestationObject = (credentials as any).response.attestationObject;
      const clientDataJSON = (credentials as any).response.clientDataJSON;
      const rawId = (credentials as any).rawId;

      return {
        id: credentials.id,
        rawId: coerceToBase64Url(rawId, "rawId"),
        type: credentials.type,
        response: {
          attestationObject: coerceToBase64Url(attestationObject, "attestationObject"),
          clientDataJSON: coerceToBase64Url(clientDataJSON, "clientDataJSON"),
        },
      };
    } catch (error: any) {
      // NotAllowedError: the prompt was cancelled, timed out, or the device refused it.
      if (error?.name === "NotAllowedError") {
        report("Passkey registration was cancelled or timed out");
      } else {
        report("Could not register passkey");
      }
      console.error("Passkey registration error:", error);
      return undefined;
    }
  }

  // Returns true when the page is navigating on to the sign-in.
  async function submitVerify(
    passkeyId: string,
    publicKeyCredential: object,
    isCurrent: () => boolean,
    report: ReportError,
  ): Promise<boolean> {
    const response = await verifyPasskeyRegistration({
      passkeyId,
      passkeyName: "",
      publicKeyCredential,
      sessionId: useCode ? undefined : sessionId,
      userId,
    }).catch(() => undefined);

    // The person left the page while the credential was being verified.
    if (!isCurrent()) {
      return false;
    }

    if (!response) {
      report("Could not verify Passkey");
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
    <form className="w-full">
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
          // isValid first: react-hook-form only tracks the formState fields read while rendering
          disabled={!formState.isValid || loading}
          onClick={handleSubmit(runCeremony)}
          data-testid="submit-button"
        >
          {loading && <Spinner className="mr-2 h-5 w-5" />} <Translated i18nKey="set.submit" namespace="passkey" />
        </Button>
      </div>
    </form>
  );
}

"use server";

import { completeFlowOrGetUrl } from "@/lib/actions/flow";
import { getOTPSMSResendCooldownSeconds, getOTPSMSRetryAfterSeconds, SessionUpdatedError } from "@/lib/server/challenges";
import {
  getMostRecentSessionCookie,
  getSessionCookieById,
  getSessionCookieByLoginName,
  removeSessionFromCookie,
  SessionCookieLookup,
} from "@/lib/server/cookies";
import { isEnumerationProtected, loginSettingsLoader } from "@/lib/server/enumeration-protection";
import { isClassifiedError } from "@/lib/server/grpc/interceptors/error-classification";
import { getPublicHost, getPublicHostWithProtocol } from "@/lib/server/host";
import { createLogger } from "@/lib/server/logger";
import { mailLinkRequestParams } from "@/lib/server/mail-request-proof";
import { shouldEnforceMFA } from "@/lib/server/mfa-helper";
import { passwordChangeRedirect } from "@/lib/server/password-change";
import { reauthenticate } from "@/lib/server/reauthenticate";
import { getServiceConfig } from "@/lib/server/service-url";
import {
  getSessionValidity,
  hasVerifiedPrimaryFactor,
  loadSession,
  reportMissingSessionCookie,
  resolveSession,
  SESSION_RESOLUTION_MESSAGE_KEYS,
} from "@/lib/server/session";
import { createSessionAndUpdateCookie, setSessionAndUpdateCookie } from "@/lib/server/session-cookie";
import {
  deleteSession,
  getLoginSettings,
  getSecuritySettings,
  humanMFAInitSkipped,
  listUsers,
  ServiceConfig,
} from "@/lib/server/zitadel";
import { Code, create, Duration, timestampDate } from "@zitadel/client";
import {
  Challenges,
  RequestChallenges,
  RequestChallenges_OTPEmail_SendCodeSchema,
  UserVerificationRequirement,
} from "@zitadel/proto/zitadel/session/v2/challenge_pb";
import { Session } from "@zitadel/proto/zitadel/session/v2/session_pb";
import { Checks, ChecksSchema } from "@zitadel/proto/zitadel/session/v2/session_service_pb";
import { getTranslations } from "next-intl/server";
import { headers } from "next/headers";

const logger = createLogger("session");

/**
 * Server actions are public endpoints, so every argument is caller-controlled. The session an
 * action acts on is therefore always resolved from the caller's own signed `sessions` cookie and
 * loaded from ZITADEL with that cookie's token, never taken from the request body.
 */
async function loadCallerSession({
  serviceConfig,
  sessionId,
  loginName,
  organization,
}: {
  serviceConfig: ServiceConfig;
  sessionId?: string;
  loginName?: string;
  organization?: string;
}): Promise<Session | undefined> {
  const sessionCookie = sessionId
    ? await getSessionCookieById({ sessionId })
    : loginName
      ? await getSessionCookieByLoginName({ loginName, organization })
      : undefined;

  if (!sessionCookie) {
    return undefined;
  }

  return loadSession(serviceConfig, sessionCookie);
}

export async function skipMFAAndContinueWithNextUrl({
  requestId,
  loginName,
  sessionId,
  organization,
}: {
  loginName?: string;
  sessionId?: string;
  requestId?: string;
  organization?: string;
}): Promise<{ redirect: string } | { error: string } | { samlData: { url: string; fields: Record<string, string> } }> {
  const _headers = await headers();
  const { serviceConfig } = getServiceConfig(_headers);

  const session = await loadCallerSession({ serviceConfig, sessionId, loginName, organization });
  const userId = session?.factors?.user?.id;

  // only a user who just authenticated may skip the MFA setup prompt, and only for themselves
  if (!session || !userId || !hasVerifiedPrimaryFactor(session).valid) {
    return { error: "Could not skip MFA and continue" };
  }

  const userLoginSettings = await getLoginSettings({ serviceConfig, organization: session.factors?.user?.organizationId });

  if (shouldEnforceMFA(session, userLoginSettings)) {
    return { error: "Could not skip MFA and continue" };
  }

  const loginSettings = await getLoginSettings({ serviceConfig, organization: organization });

  await humanMFAInitSkipped({ serviceConfig, userId });

  if (requestId && session.id) {
    return completeFlowOrGetUrl(
      {
        sessionId: session.id,
        requestId: requestId,
        organization: organization,
      },
      loginSettings?.defaultRedirectUri,
    );
  } else if (session.factors?.user?.loginName) {
    return completeFlowOrGetUrl(
      {
        loginName: session.factors.user.loginName,
        organization: organization,
      },
      loginSettings?.defaultRedirectUri,
    );
  }

  return { error: "Could not skip MFA and continue" };
}

export type ContinueWithSessionCommand = { sessionId: string; requestId?: string };

export async function continueWithSession({ sessionId, requestId }: ContinueWithSessionCommand) {
  const _headers = await headers();
  const { serviceConfig } = getServiceConfig(_headers);

  const t = await getTranslations("error");

  const session = await loadCallerSession({ serviceConfig, sessionId });

  if (!session?.factors?.user) {
    return { error: t("couldNotContinueSession") };
  }

  const loginSettings = await getLoginSettings({ serviceConfig, organization: session.factors.user.organizationId });

  // Validate session (including MFA) before completing the flow
  const validity = await getSessionValidity({ serviceConfig, session });

  if (!validity.valid && validity.passwordChange) {
    // the session passed every check but the required password change: ask for it now
    return passwordChangeRedirect(session, undefined, requestId);
  }

  if (!validity.valid) {
    logger.warn("continueWithSession: session is not valid (e.g. MFA not completed), redirecting to re-authenticate", {
      sessionId: session.id,
    });

    // Redirect user to re-authenticate (will route to MFA page if password is still valid)
    return (await reauthenticate(serviceConfig, session, requestId)) ?? { error: t("couldNotContinueSession") };
  }

  if (requestId && session.id) {
    return completeFlowOrGetUrl(
      {
        sessionId: session.id,
        requestId: requestId,
        organization: session.factors.user.organizationId,
      },
      loginSettings?.defaultRedirectUri,
    );
  }

  return completeFlowOrGetUrl(
    {
      loginName: session.factors.user.loginName,
      organization: session.factors.user.organizationId,
    },
    loginSettings?.defaultRedirectUri,
  );
}

export type UpdateSessionCommand = {
  loginName?: string;
  sessionId?: string;
  organization?: string;
  checks?: Checks;
  requestId?: string;
  challenges?: RequestChallenges;
};

/**
 * Steps that only work on the session they were started on. A second factor completes a session
 * that already holds a verified first factor, and a WebAuthN assertion answers the challenge of one
 * session. A new session has neither, so these steps never create one.
 *
 * U2F is a WebAuthN challenge that does not require user verification. Only the challenge of a
 * passkey login (user verification required) may start on a new session.
 */
function needsExistingSession(checks?: Checks, challenges?: RequestChallenges): boolean {
  return needsVerifiedFirstFactor(checks, challenges) || !!checks?.webAuthN;
}

/**
 * The second factor steps: they are only taken on a session whose first factor (password, passkey
 * or identity provider) was verified. Otherwise knowing a login name would be enough to have a
 * code sent to its user, or to guess the codes of a second factor.
 *
 * The WebAuthN check is not listed: a passkey login verifies it on a session without a first
 * factor, and a U2F check cannot pass without its challenge, which is listed.
 */
function needsVerifiedFirstFactor(checks?: Checks, challenges?: RequestChallenges): boolean {
  const u2fChallenge =
    !!challenges?.webAuthN && challenges.webAuthN.userVerificationRequirement !== UserVerificationRequirement.REQUIRED;

  return !!(
    checks?.totp ||
    checks?.otpSms ||
    checks?.otpEmail ||
    challenges?.otpSms ||
    challenges?.otpEmail ||
    u2fChallenge
  );
}

/**
 * This action only completes second factors and passkeys. The primary checks (user, password,
 * IDP intent) run through their own actions, which enforce the login policy first, so they are
 * dropped here instead of being forwarded to the session API.
 */
function pickSecondFactorChecks(checks?: Checks): Checks | undefined {
  if (!checks) {
    return undefined;
  }

  return create(ChecksSchema, {
    webAuthN: checks.webAuthN,
    totp: checks.totp,
    otpSms: checks.otpSms,
    otpEmail: checks.otpEmail,
  });
}

/**
 * The WebAuthN relying party and the link in the OTP email are always derived from the host this
 * request was served on (the same host that is forwarded to and validated by ZITADEL), never taken
 * from the caller. Otherwise anyone could make ZITADEL send a genuine OTP email whose link points
 * to a host of their choice.
 */
async function bindChallengesToHost(
  challenges: RequestChallenges | undefined,
  hostWithProtocol: string,
  requestId?: string,
): Promise<RequestChallenges | undefined> {
  if (!challenges) {
    return undefined;
  }

  const bound = { ...challenges };

  if (bound.webAuthN) {
    bound.webAuthN = { ...bound.webAuthN, domain: new URL(hostWithProtocol).hostname };
  }

  if (bound.otpEmail) {
    const basePath = process.env.NEXT_PUBLIC_BASE_PATH ?? "";
    const urlTemplate =
      `${hostWithProtocol}${basePath}/otp/email?code={{.Code}}&userId={{.UserID}}&sessionId={{.SessionID}}` +
      (await mailLinkRequestParams(requestId));

    bound.otpEmail = {
      ...bound.otpEmail,
      deliveryType: { case: "sendCode", value: create(RequestChallenges_OTPEmail_SendCodeSchema, { urlTemplate }) },
    };
  }

  return bound;
}

async function isProtectedFromSessionByLoginName(serviceConfig: ServiceConfig, organization?: string): Promise<boolean> {
  const loadLoginSettings = loginSettingsLoader(serviceConfig);

  return (
    (await isEnumerationProtected({ serviceConfig, loadLoginSettings })) ||
    (!!organization && (await isEnumerationProtected({ serviceConfig, organization, loadLoginSettings })))
  );
}

export async function updateOrCreateSession(options: UpdateSessionCommand) {
  const { loginName, sessionId, organization, requestId } = options;
  const checks = pickSecondFactorChecks(options.checks);

  const _headers = await headers();
  const { serviceConfig } = getServiceConfig(_headers);
  const host = getPublicHost(_headers);

  const t = await getTranslations("verify.errors");
  const tError = await getTranslations("error");

  if (!host) {
    return { error: "Could not get host" }; // Technical error, maybe leave or translate if key exists
  }

  const challenges = await bindChallengesToHost(options.challenges, getPublicHostWithProtocol(_headers), requestId);

  let recentSession = sessionId
    ? await getSessionCookieById({ sessionId })
    : loginName
      ? await getSessionCookieByLoginName({ loginName, organization })
      : await getMostRecentSessionCookie();

  const stepNeedsSession = needsExistingSession(checks, challenges);

  if (!recentSession) {
    // A new session only holds the user check. That starts a passkey login, but it can never complete
    // a step that was started on the session that got lost.
    //
    // A session created from a bare login name also tells whether the user exists. The user is searched
    // over all organizations, so the organization the caller sends does not say whose settings apply:
    // no session is created while enumeration protection is on for the instance or for that organization.
    // sendLoginname creates the session where a protected flow needs one.
    if (!loginName || stepNeedsSession || (await isProtectedFromSessionByLoginName(serviceConfig, organization))) {
      // exactly the lookup of the getter above, so the miss is explained for what was looked up
      const lookup: SessionCookieLookup = sessionId
        ? { by: "id", sessionId }
        : loginName
          ? { by: "loginName", loginName, organization }
          : { by: "mostRecent" };
      const reason = await reportMissingSessionCookie("update_session", lookup);
      // the reason stays in the logs, the caller only learns that retrying cannot succeed
      return { error: tError(SESSION_RESOLUTION_MESSAGE_KEYS[reason]), sessionLost: true };
    }

    const checks = create(ChecksSchema, {
      user: { search: { case: "loginName", value: loginName } },
    });

    // the challenges are requested by the setSession call below, requesting them here as well would send every code twice
    const result = await createSessionAndUpdateCookie({
      checks,
      requestId,
    }).catch((error) => {
      if (isClassifiedError(error) && error.isUserError) {
        logger.warn("Could not create session (client error)", { grpcCode: error.code, httpStatus: error.httpStatus });
      } else {
        logger.error("Could not create session (server error)", { error });
      }
      return undefined;
    });

    if (result && "sessionCookie" in result) {
      recentSession = result.sessionCookie;
    }

    if (!recentSession) {
      return {
        error: t("couldNotFindSession"),
      };
    }
  }

  if (challenges?.otpSms) {
    const retryAfterSeconds = getOTPSMSRetryAfterSeconds(recentSession.otpSmsSentTs);
    if (retryAfterSeconds > 0) {
      // no error message: the UI shows the countdown on the resend button instead
      return { retryAfterSeconds };
    }
  }

  // Set for a second factor step: the session as it was when its first factor was confirmed.
  let verifiedSession: Session | undefined;

  if (needsVerifiedFirstFactor(checks, challenges)) {
    const existing = await resolveSession(serviceConfig, recentSession, "update_session");

    // whether the first factor was verified is unknown (e.g. the API is unavailable): nothing is sent, the user can retry
    if (existing.reason === "session_lookup_failed") {
      return { error: tError(SESSION_RESOLUTION_MESSAGE_KEYS[existing.reason]) };
    }

    if (!existing.session || !hasVerifiedPrimaryFactor(existing.session).valid) {
      const reason = existing.reason ?? "server_session_not_found";
      logger.warn(
        "LOGIN_SECOND_FACTOR_REFUSED: refused a second factor step on a session without a valid, verified first factor",
        {
          code: "LOGIN_SECOND_FACTOR_REFUSED",
          reason,
          sessionId: recentSession.id,
          firstFactorVerified: !!existing.session && !!hasVerifiedPrimaryFactor(existing.session).verifiedAt,
        },
      );
      // the login has to start over, like for a session that is gone
      return { error: tError(SESSION_RESOLUTION_MESSAGE_KEYS[reason]), sessionLost: true };
    }

    verifiedSession = existing.session;
  }

  // The lifetime always comes from the login policy of the session's user (the cookie entry is
  // signed and its organization set from the session), never from the caller.
  const loginSettings = await getLoginSettings({ serviceConfig, organization: recentSession.organization ?? organization });

  let lifetime = checks?.webAuthN
    ? loginSettings?.multiFactorCheckLifetime // TODO different lifetime for webauthn u2f/passkey
    : checks?.totp || checks?.otpEmail || checks?.otpSms
      ? loginSettings?.secondFactorCheckLifetime
      : undefined;

  if (!lifetime || !lifetime.seconds) {
    logger.warn("No lifetime provided for session, defaulting to 24 hours");
    lifetime = {
      seconds: BigInt(60 * 60 * 24), // default to 24 hours
      nanos: 0,
    } as Duration;
  }

  let session;
  try {
    session = await setSessionAndUpdateCookie({
      recentCookie: recentSession,
      checks,
      challenges,
      requestId,
      lifetime,
    });
  } catch (error) {
    // the code was already sent for this session: creating a new session with the same challenge would send
    // a second code, and the first one could not be verified against the new session
    if (error instanceof SessionUpdatedError && (challenges?.otpSms || challenges?.otpEmail)) {
      throw error;
    }

    // Creating a new session below replaces the cookie entry and drops the factors of the existing session.
    // a second factor step was just confirmed to be on a usable session, so that one is not loaded again
    const existing = verifiedSession
      ? { session: verifiedSession, reason: undefined }
      : await resolveSession(serviceConfig, recentSession, "update_session");

    // Whether the session still exists is unknown (e.g. the API is unavailable), so it is neither
    // replaced nor reported as lost: the caller reports the failed update and the user can retry.
    if (existing.reason === "session_lookup_failed") {
      throw error;
    }

    const expired = existing.session?.expirationDate ? timestampDate(existing.session.expirationDate) < new Date() : false;

    // The session is still usable, so the update itself was rejected (e.g. a wrong code). The caller
    // reports that, and a session with a verified first factor is never replaced by one without.
    const usable = existing.session && (stepNeedsSession ? !expired : hasVerifiedPrimaryFactor(existing.session).valid);
    if (usable) {
      throw error;
    }

    // The session is gone or expired. A step that was started on it cannot continue on a new session,
    // so only the steps that start a login do.
    if (stepNeedsSession) {
      const reason = existing.reason ?? "server_session_not_found";
      logger.warn("LOGIN_SESSION_UPDATE_FAILED: could not update the session and did not replace it with a new one", {
        code: "LOGIN_SESSION_UPDATE_FAILED",
        reason,
        sessionId: recentSession.id,
        expired,
        grpcCode: isClassifiedError(error) ? error.code : undefined,
      });
      return { error: tError(SESSION_RESOLUTION_MESSAGE_KEYS[reason]), sessionLost: true };
    }

    // The signed cookie entry says whose session is replaced, the caller does not get to pick another user.
    const loginNameForCreation = recentSession.loginName || options.loginName;
    const orgForCreation = recentSession.organization || options.organization;

    if (!loginNameForCreation) {
      throw error;
    }

    const users = await listUsers({
      serviceConfig,
      loginName: loginNameForCreation,
      organizationId: orgForCreation,
    });

    if (users.details?.totalResult === BigInt(1) && users.result[0].userId) {
      const user = users.result[0];
      const newChecks = create(ChecksSchema, {
        ...(checks || {}),
        user: { search: { case: "userId", value: user.userId } } as any,
      });

      const result = await createSessionAndUpdateCookie({
        checks: newChecks,
        requestId,
        lifetime,
        challenges,
      });
      // @ts-ignore
      session = { ...result.session, challenges: result.challenges };
    } else {
      throw error;
    }
  }

  if (!session || ("error" in session && session.error)) {
    return { error: t("couldNotUpdateSession") };
  }

  // @ts-ignore
  const challengeResponse: Challenges | undefined = session.challenges;

  return {
    sessionId: session.id,
    factors: session.factors,
    // Only the WebAuthN challenge may reach the browser. `sanitizeChallenges` already stops
    // `returnCode` from being requested, so `otpSms`/`otpEmail` should always be unset here —
    // keeping the projection explicit means no OTP code can leak through this boundary even
    // if that ever regresses (GHSA-3gwm-5wx8-4gm6).
    challenges: challengeResponse?.webAuthN ? { webAuthN: challengeResponse.webAuthN } : undefined,
    // lets the UI count down until the next OTP SMS may be requested
    retryAfterSeconds: challenges?.otpSms ? getOTPSMSResendCooldownSeconds() : undefined,
  };
}

type ClearSessionOptions = {
  sessionId: string;
  // By default this is a sign out: the session is terminated but its entry in the `sessions`
  // cookie is kept, so the account stays in the account picker as signed out. This is what an
  // RP-initiated logout with an `id_token_hint` leaves behind as well, where the backend
  // terminates the session itself. Pass `false` to also remove the account from this browser.
  // An entry whose token the backend rejects is always removed.
  keepAccount?: boolean;
};

export async function clearSession(options: ClearSessionOptions): Promise<{ error?: string } | void> {
  const _headers = await headers();
  const { serviceConfig } = getServiceConfig(_headers);

  const { sessionId, keepAccount = true } = options;

  const sessionCookie = await getSessionCookieById({ sessionId });

  if (!sessionCookie) {
    return;
  }

  let tokenRejected = false;
  try {
    const deleteResponse = await deleteSession({
      serviceConfig,
      sessionId: sessionCookie.id,
      sessionToken: sessionCookie.token,
    });
    if (!deleteResponse) {
      throw new Error("Could not delete session");
    }
  } catch (error) {
    // The backend verifies the cookie's token before it looks at the session
    // state, so PermissionDenied is what a session that no longer exists answers
    // (nothing to verify against). It is also what a live session with a stale
    // cookie token would answer; we deliberately prune the cookie entry in both
    // cases, even when the account is to be kept: nothing was terminated, the
    // rejected token would only get in the way of the next sign in, and without
    // it the server-side session cannot be used by anyone and simply expires.
    // Every other failure keeps the entry and is reported so the caller can
    // show it.
    // (A session terminated by an RP-initiated logout keeps its token id, so
    // deleting it again succeeds and never reaches this branch.)
    if (!isClassifiedError(error) || error.code !== Code.PermissionDenied) {
      logger.error("clearSession: could not delete session", { sessionId: sessionCookie.id, error });
      const t = await getTranslations("error");
      return { error: t("couldNotClearSession") };
    }

    logger.warn("clearSession: session rejected the cookie token (gone or stale), pruning cookie entry", {
      sessionId: sessionCookie.id,
    });
    tokenRejected = true;
  }

  if (keepAccount && !tokenRejected) {
    return;
  }

  // Only needed for the cookie rewrite, so it must not gate the delete above.
  const securitySettings = await getSecuritySettings({ serviceConfig });
  const iFrameEnabled = !!securitySettings?.embeddedIframe?.enabled;

  await removeSessionFromCookie({ session: sessionCookie, iFrameEnabled });
}

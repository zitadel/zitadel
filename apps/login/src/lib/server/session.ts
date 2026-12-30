import "server-only";

import {
  explainSessionCookieMiss,
  getMostRecentCookieWithLoginname,
  getSessionCookieById,
  SessionCookieLookup,
  SessionCookieMiss,
} from "@/lib/server/cookies";
import { createLogger } from "@/lib/server/logger";
import { checkMFAFactors, hasRecentlyPassedRequiredSecondFactor } from "@/lib/server/mfa-helper";
import { loadPasswordChangeState } from "@/lib/server/password-change";
import { checkPasswordChangeRequired, shouldEnforceMFA } from "@/lib/server/verify-helper";
import {
  getLoginSettings,
  getPasswordExpirySettings,
  getSession,
  getUserByID,
  listAuthenticationMethodTypes,
  ServiceConfig,
} from "@/lib/server/zitadel";
import { Timestamp, timestampDate } from "@zitadel/client";
import { AuthRequest } from "@zitadel/proto/zitadel/oidc/v2/authorization_pb";
import { SAMLRequest } from "@zitadel/proto/zitadel/saml/v2/authorization_pb";
import { Session } from "@zitadel/proto/zitadel/session/v2/session_pb";
import { HumanUser, User } from "@zitadel/proto/zitadel/user/v2/user_pb";
import { AuthenticationMethodType } from "@zitadel/proto/zitadel/user/v2/user_service_pb";

const logger = createLogger("session");

/**
 * Why a session that a flow expected could not be resolved from the browser's `sessions` cookie.
 *
 * The cookie reasons (`cookie_missing`, `cookie_invalid`, `session_entry_not_found`) come from
 * `explainSessionCookieMiss`. The others are answers of the API for an entry the cookie holds:
 *
 * - `server_session_not_found`: the API no longer knows the session
 * - `session_token_rejected`: the session exists, the API rejects the token of the cookie entry
 * - `session_lookup_failed`: the API call failed for another reason
 */
type SessionResolutionFailure =
  SessionCookieMiss["reason"] | "server_session_not_found" | "session_token_rejected" | "session_lookup_failed";

type SessionResolution =
  { session: Session; reason?: undefined } | { session?: undefined; reason: SessionResolutionFailure };

// Stable codes to search the logs for, one per failure reason.
const SESSION_RESOLUTION_LOG_CODES: Record<SessionResolutionFailure, string> = {
  cookie_missing: "LOGIN_SESSION_COOKIE_MISSING",
  cookie_invalid: "LOGIN_SESSION_COOKIE_INVALID",
  session_entry_not_found: "LOGIN_SESSION_ENTRY_NOT_FOUND",
  server_session_not_found: "LOGIN_SESSION_NOT_FOUND",
  session_token_rejected: "LOGIN_SESSION_TOKEN_REJECTED",
  session_lookup_failed: "LOGIN_SESSION_LOOKUP_FAILED",
};

/**
 * Keys in the `error` namespace. An invalid signature and a rejected token share one generic
 * message, the log code tells them apart.
 */
export const SESSION_RESOLUTION_MESSAGE_KEYS: Record<SessionResolutionFailure, string> = {
  cookie_missing: "sessionResolution.cookieMissing",
  cookie_invalid: "sessionResolution.cookieInvalid",
  session_entry_not_found: "sessionResolution.entryNotFound",
  server_session_not_found: "sessionResolution.sessionNotFound",
  session_token_rejected: "sessionResolution.cookieInvalid",
  session_lookup_failed: "sessionResolution.lookupFailed",
};

type SessionResolutionFailureDetails = {
  reason: SessionResolutionFailure;
  context: Record<string, unknown>;
  error?: unknown;
};

function logSessionResolutionFailure(source: string, { reason, context, error }: SessionResolutionFailureDetails) {
  const code = SESSION_RESOLUTION_LOG_CODES[reason];
  const meta = { code, reason, source, ...context };

  if (reason === "session_lookup_failed") {
    logger.error(`${code}: could not resolve the session`, { ...meta, error });
  } else {
    logger.warn(`${code}: could not resolve the session`, meta);
  }
}

/**
 * Classifies and logs why the `sessions` cookie holds no entry for the lookup. For callers that
 * need a session to continue: pass the lookup of the cookie getter that returned nothing.
 */
export async function reportMissingSessionCookie(
  source: string,
  lookup: SessionCookieLookup,
): Promise<SessionCookieMiss["reason"]> {
  const miss = await explainSessionCookieMiss(lookup);
  logSessionResolutionFailure(source, miss);
  return miss.reason;
}

async function fetchSession(
  serviceConfig: ServiceConfig,
  cookie: { id: string; token: string },
): Promise<{ session: Session } | SessionResolutionFailureDetails> {
  try {
    const { session } = await getSession({ serviceConfig, sessionId: cookie.id, sessionToken: cookie.token });
    if (session) {
      return { session };
    }
    return { reason: "server_session_not_found", context: { sessionId: cookie.id } };
  } catch (error) {
    const { Code, ConnectError } = await import("@connectrpc/connect");
    const grpcCode = error instanceof ConnectError ? error.code : undefined;
    const context = { sessionId: cookie.id, grpcCode: grpcCode !== undefined ? Code[grpcCode] : undefined };

    // The `sessions` cookie lives for a year, so it can outlive the server-side session
    // and reference one the session projection no longer holds, e.g. the user logged out, an
    // admin/API terminated the session, or the user/org/instance was removed. In that
    // case getSession throws `not_found`.
    if (grpcCode === Code.NotFound) {
      return { reason: "server_session_not_found", context };
    }
    // The session still exists but the cookie's token no longer matches it (e.g. the token was
    // rotated by a later session update whose cookie never reached the browser): getSession
    // throws `permission_denied` (QUERY-dsfr3).
    if (grpcCode === Code.PermissionDenied) {
      return { reason: "session_token_rejected", context };
    }
    return { reason: "session_lookup_failed", context, error };
  }
}

/**
 * Resolves the session of a cookie entry. Never throws: every failure is logged with its code
 * and returned as a reason.
 */
export async function resolveSession(
  serviceConfig: ServiceConfig,
  cookie: { id: string; token: string },
  source: string,
): Promise<SessionResolution> {
  const result = await fetchSession(serviceConfig, cookie);
  if ("session" in result) {
    return { session: result.session };
  }

  logSessionResolutionFailure(source, result);
  return { reason: result.reason };
}

type LoadMostRecentSessionParams = {
  serviceConfig: ServiceConfig;
  sessionParams: {
    loginName?: string;
    organization?: string;
  };
};

/**
 * Like `loadMostRecentSession`, for pages that cannot continue without the session:
 * it keeps the reason why the session could not be resolved and logs it.
 */
export async function resolveMostRecentSession(
  { serviceConfig, sessionParams }: LoadMostRecentSessionParams,
  source: string,
): Promise<SessionResolution> {
  const recent = await getMostRecentCookieWithLoginname(sessionParams);

  if (!recent) {
    return { reason: await reportMissingSessionCookie(source, { by: "mostRecent", ...sessionParams }) };
  }

  return resolveSession(serviceConfig, recent, source);
}

/**
 * Like `loadSessionById`, for pages that cannot continue without the session:
 * it keeps the reason why the session could not be resolved and logs it.
 */
export async function resolveSessionById(
  serviceConfig: ServiceConfig,
  sessionId: string,
  organization: string | undefined,
  source: string,
): Promise<SessionResolution> {
  const recent = await getSessionCookieById({ sessionId, organization });

  if (!recent) {
    return { reason: await reportMissingSessionCookie(source, { by: "id", sessionId, organization }) };
  }

  return resolveSession(serviceConfig, recent, source);
}

export async function loadMostRecentSession({
  serviceConfig,
  sessionParams,
}: LoadMostRecentSessionParams): Promise<Session | undefined> {
  const recent = await getMostRecentCookieWithLoginname({
    loginName: sessionParams.loginName,
    organization: sessionParams.organization,
  });

  if (!recent) {
    return undefined;
  }

  return loadSession(serviceConfig, recent);
}

export async function loadSessionById(
  serviceConfig: ServiceConfig,
  sessionId: string,
  organization?: string,
): Promise<Session | undefined> {
  const recent = await getSessionCookieById({ sessionId, organization });

  if (!recent) {
    return undefined;
  }

  return loadSession(serviceConfig, recent);
}

/**
 * Returns undefined when the API no longer knows the session or rejects the cookie's token,
 * instead of letting the error crash the caller's render. Every call site handles an undefined
 * session, either with a graceful fallback or by throwing its own explicit "no session" error.
 * Any other failure is thrown.
 */
export async function loadSession(
  serviceConfig: ServiceConfig,
  cookie: { id: string; token: string },
): Promise<Session | undefined> {
  const result = await fetchSession(serviceConfig, cookie);
  if ("session" in result) {
    return result.session;
  }

  if (result.reason === "session_lookup_failed") {
    throw result.error;
  }

  logSessionResolutionFailure("load_session", result);
  return undefined;
}

/**
 * A session proves genuine (primary) authentication when a primary factor — password,
 * passkey/WebAuthn or IDP intent — has been verified and the session has not expired.
 *
 * A WebAuthn factor only counts as a *primary* factor when it was user-verified
 * (`userVerified` true, i.e. passwordless login). A presence-only WebAuthn assertion is a
 * second-factor (U2F) check and must NOT be treated as primary authentication — mirroring
 * how `mfa-helper` distinguishes "authenticated with passkey" from a 2FA WebAuthn check.
 *
 * This is the shared gate behind both the credential-enrollment guard
 * (`getEnrollmentAuthorizationError`) and the MFA-setup page, so an "identify-only"
 * session (only `factors.user` set, produced by submitting a login name) is never enough
 * to attach a new authenticator (GHSA-45f2-5q3r-xgg6).
 */
export function hasVerifiedPrimaryFactor(session: Partial<Session>): {
  valid: boolean;
  verifiedAt?: Timestamp;
} {
  const validPassword = session?.factors?.password?.verifiedAt;
  const validPasskey =
    session?.factors?.webAuthN?.verifiedAt && !!session?.factors?.webAuthN?.userVerified
      ? session?.factors?.webAuthN?.verifiedAt
      : undefined;
  const validIDP = session?.factors?.intent?.verifiedAt;

  const stillValid = session.expirationDate ? timestampDate(session.expirationDate) > new Date() : true;

  const verifiedAt = validPassword || validPasskey || validIDP;
  const valid = !!(verifiedAt && stillValid);

  return { valid, verifiedAt };
}

/** The authentication methods that are second factors (a passkey is multi-factor on its own). */
export const SECOND_FACTOR_METHODS = [
  AuthenticationMethodType.TOTP,
  AuthenticationMethodType.OTP_EMAIL,
  AuthenticationMethodType.OTP_SMS,
  AuthenticationMethodType.U2F,
];

/**
 * Reports whether the session has verified one of the second factors in `authMethods`, the
 * user's configured authentication methods. A user-verified passkey is not considered here;
 * callers that treat it as multi-factor check it separately.
 */
export function hasVerifiedSecondFactor(session: Partial<Session>, authMethods: AuthenticationMethodType[]): boolean {
  const factors = session.factors;
  return (
    (authMethods.includes(AuthenticationMethodType.TOTP) && !!factors?.totp?.verifiedAt) ||
    (authMethods.includes(AuthenticationMethodType.OTP_EMAIL) && !!factors?.otpEmail?.verifiedAt) ||
    (authMethods.includes(AuthenticationMethodType.OTP_SMS) && !!factors?.otpSms?.verifiedAt) ||
    (authMethods.includes(AuthenticationMethodType.U2F) && !!factors?.webAuthN?.verifiedAt)
  );
}

async function getHumanUser(serviceConfig: ServiceConfig, userId: string): Promise<HumanUser | undefined> {
  const userResponse = await getUserByID({ serviceConfig, userId });
  return userResponse?.user?.type.case === "human" ? userResponse.user.type.value : undefined;
}

/**
 * Returns the redirect to /password/change when a session must not complete a flow because its
 * user has to change the password. Undefined otherwise.
 *
 * The interactive password login enforces this with checkPasswordChangeRequired. An established
 * session has to pass the same check before it completes a flow, otherwise a forced change is
 * skipped for as long as the session lives (GHSA-4m83-xhx8-mmqq):
 *
 * - A session with a verified password is checked for the user's "change required" flag and for
 *   the organization's password expiry policy, also when it has a WebAuthN factor: the user
 *   verification flag of that factor is set by the authenticator for U2F checks too, so it does
 *   not tell a passkey sign-in apart.
 * - A session with a WebAuthN factor and neither a password nor an IDP check, of a user with U2F
 *   configured, is checked for the "change required" flag only. A password change removes the
 *   password check from the user's existing sessions, so after an admin forces a change, a
 *   session from a sign-in with password and U2F is left with only the U2F check, and that cannot
 *   be told apart from a passkey check. The expiry policy does not apply: a session only loses its
 *   password check through a password change, which resets the password's age.
 * - Other sessions (passkey sign-ins of users without U2F, IDP sign-ins) are not checked, as such
 *   a sign-in does not use the password.
 *
 * `humanUser` and `authMethods` are loaded when the caller does not pass them.
 */
export async function getPendingPasswordChange({
  serviceConfig,
  session,
  humanUser,
  authMethods,
  requestId,
}: {
  serviceConfig: ServiceConfig;
  session: Session;
  humanUser?: HumanUser;
  authMethods?: AuthenticationMethodType[];
  requestId?: string;
}): Promise<{ redirect: string } | undefined> {
  const factors = session.factors;
  const user = factors?.user;
  // A session without a user cannot be checked.
  if (!user) {
    return undefined;
  }

  // The session was signed in with a password: check the "change required" flag and the expiry policy.
  const signedInWithPassword = !!factors.password?.verifiedAt;

  // No password check: a WebAuthN check without an IDP check may be a U2F check whose password check
  // was removed by a forced password change. That is only possible for a user with U2F.
  let leftOverU2F = false;
  if (!signedInWithPassword && factors.webAuthN?.verifiedAt && !factors.intent?.verifiedAt) {
    const methods = authMethods ?? (await listAuthenticationMethodTypes({ serviceConfig, userId: user.id })).authMethodTypes;
    leftOverU2F = !!methods?.includes(AuthenticationMethodType.U2F);
  }

  // Any other session (passkey sign-in of a user without U2F, IDP sign-in) did not use the password,
  // so a pending change does not apply.
  if (!signedInWithPassword && !leftOverU2F) {
    return undefined;
  }

  // Without expiry settings, checkPasswordChangeRequired only checks the "change required" flag.
  const expirySettings = signedInWithPassword
    ? await getPasswordExpirySettings({ serviceConfig, orgId: user.organizationId })
    : undefined;

  return checkPasswordChangeRequired(
    expirySettings,
    session,
    humanUser ?? (await getHumanUser(serviceConfig, user.id)),
    undefined,
    requestId,
  );
}

/**
 * Returns the second factor step of a session that has a verified first factor and only lacks the
 * second one, the same step the sign-in itself continues with. Undefined for any other session.
 */
export async function getPendingSecondFactor({
  serviceConfig,
  session,
  requestId,
}: {
  serviceConfig: ServiceConfig;
  session: Session;
  requestId?: string;
}): Promise<{ redirect: string } | undefined> {
  const user = session.factors?.user;
  // also covers an expired session: it can no longer be updated with a second factor
  if (!user || !hasVerifiedPrimaryFactor(session).valid) {
    return undefined;
  }

  const [loginSettings, { authMethodTypes }] = await Promise.all([
    getLoginSettings({ serviceConfig, organization: user.organizationId }),
    listAuthenticationMethodTypes({ serviceConfig, userId: user.id }),
  ]);

  // The same rule as getSessionValidity: one of the user's own second factors, or any if there are none.
  // If it is met, the session is invalid for another reason, and asking again would lead back here.
  const userSecondFactors = (authMethodTypes ?? []).filter((method) => SECOND_FACTOR_METHODS.includes(method));
  if (hasVerifiedSecondFactor(session, userSecondFactors.length ? userSecondFactors : SECOND_FACTOR_METHODS)) {
    return undefined;
  }

  return checkMFAFactors(serviceConfig, session, loginSettings, authMethodTypes ?? [], undefined, requestId);
}

/**
 * Whether a session may complete a flow. When it may not only because the user must change their
 * password, `passwordChange` says whether the change can be asked for right away: the session recently
 * passed the second factor the user has or the policy requires. Otherwise the user must sign in again.
 */
export type SessionValidity = { valid: true } | { valid: false; passwordChange?: boolean };

/**
 * mfa is required, session is not valid anymore (e.g. session expired, user logged out, etc.)
 * to check for mfa for automatically selected session -> const response = await listAuthenticationMethodTypes(userId);
 **/
export async function getSessionValidity({
  serviceConfig,
  session,
}: {
  serviceConfig: ServiceConfig;
  session: Session;
}): Promise<SessionValidity> {
  // session can't be checked without user
  if (!session.factors?.user) {
    return { valid: false };
  }

  let mfaValid = true;

  // Check if user authenticated via different methods
  const validIDP = session?.factors?.intent?.verifiedAt;
  const validPassword = session?.factors?.password?.verifiedAt;
  const validPasskey = session?.factors?.webAuthN?.verifiedAt;

  // Get login settings to determine if MFA is actually required by policy
  const loginSettings = await getLoginSettings({ serviceConfig, organization: session.factors?.user?.organizationId });

  // Use the existing shouldEnforceMFA function to determine if MFA is required
  const isMfaRequired = shouldEnforceMFA(session, loginSettings);

  // Always check auth methods to see if the user has MFA factors configured
  const authMethodTypes = await listAuthenticationMethodTypes({ serviceConfig, userId: session.factors.user.id });

  const authMethods = authMethodTypes.authMethodTypes;
  // Filter to only MFA methods (exclude PASSWORD and PASSKEY)
  const mfaMethods = authMethods?.filter((method) => SECOND_FACTOR_METHODS.includes(method));

  // A user-verified passkey (possession + user verification) is inherently multi-factor.
  // Mirrors the passkey escape in checkMFAFactors, which never prompts for an additional
  // second factor after a passkey login. Without this, users with a passkey plus a
  // configured TOTP/OTP factor get stuck in a redirect loop on /passkey, because the
  // flow never asks for the second factor but this check would deem the session invalid.
  const hasAuthenticatedWithPasskey = !!session.factors.webAuthN?.verifiedAt && !!session.factors.webAuthN?.userVerified;

  if (mfaMethods && mfaMethods.length > 0) {
    // User has MFA methods configured — they must be verified regardless of policy,
    // unless the session was already authenticated with a user-verified passkey
    mfaValid = hasAuthenticatedWithPasskey || hasVerifiedSecondFactor(session, mfaMethods);
  } else if (isMfaRequired) {
    // No MFA methods configured, but MFA is forced by policy — check for any verified MFA factors
    const otpEmail = session.factors.otpEmail?.verifiedAt;
    const otpSms = session.factors.otpSms?.verifiedAt;
    const totp = session.factors.totp?.verifiedAt;
    const webAuthN = session.factors.webAuthN?.verifiedAt;

    mfaValid = !!(otpEmail || otpSms || totp || webAuthN);
  }

  // If user has no MFA methods and MFA is not required by policy, mfaValid remains true

  const stillValid = session.expirationDate ? timestampDate(session.expirationDate).getTime() > new Date().getTime() : true;

  if (!stillValid) {
    console.warn(
      "[Session] Session is expired",
      session.expirationDate ? timestampDate(session.expirationDate).toDateString() : "no expiration date",
    );
    return { valid: false };
  }

  const validChecks = !!(validPassword || validPasskey || validIDP);

  if (!validChecks) {
    return { valid: false };
  }

  if (!mfaValid) {
    console.warn("[Session] MFA is required but not valid");
    return { valid: false };
  }

  // A session that signed in with a password the user must change is not done yet: the login asks for
  // the change after the second factor, and the session must not complete a flow before it is made.
  // The user is loaded at most once, for this check and the email verification.
  let user: User | undefined;
  if (validPassword) {
    try {
      const state = await loadPasswordChangeState({
        serviceConfig,
        userId: session.factors.user.id,
        orgId: session.factors.user.organizationId,
      });
      user = state.user;
      if (state.required) {
        logger.warn("[Session] Password change is required");
        // The change is offered right away only after a recent second factor, as the change action
        // requires. Otherwise the user signs in again and is asked for the change after it.
        return {
          valid: false,
          passwordChange: hasRecentlyPassedRequiredSecondFactor(session, loginSettings, authMethods ?? []),
        };
      }
    } catch (error) {
      logger.error("Could not check whether the password must be changed", { error });
      return { valid: false };
    }
  }

  // Check email verification if EMAIL_VERIFICATION environment variable is enabled. The user is
  // kept for the password change check, which loads it itself otherwise.
  let humanUser: HumanUser | undefined;
  if (process.env.EMAIL_VERIFICATION === "true") {
    if (!user) {
      user = (await getUserByID({ serviceConfig, userId: session.factors.user.id }))?.user;
    }

    humanUser = user?.type.case === "human" ? user.type.value : undefined;

    if (humanUser && !humanUser.email?.isVerified) {
      console.warn("[Session] Email is not verified");
      return { valid: false };
    }
  }

  // A session without a password check can still owe a password change: a forced change removes the
  // password check and leaves a session from a sign-in with password and U2F with only the U2F check
  // (see getPendingPasswordChange). Sessions with a password check were checked above.
  if (!validPassword && (await getPendingPasswordChange({ serviceConfig, session, humanUser, authMethods }))) {
    console.warn("[Session] Password change is required");
    return {
      valid: false,
      passwordChange: hasRecentlyPassedRequiredSecondFactor(session, loginSettings, authMethods ?? []),
    };
  }

  return { valid: true };
}

/**
 * Whether the session may complete a flow. See {@link getSessionValidity} for why it may not.
 */
export async function isSessionValid(args: { serviceConfig: ServiceConfig; session: Session }): Promise<boolean> {
  return (await getSessionValidity(args)).valid;
}

export async function findValidSession({
  serviceConfig,
  sessions,
  authRequest,
  samlRequest,
  organization,
}: {
  serviceConfig: ServiceConfig;
  sessions: Session[];
  authRequest?: AuthRequest;
  samlRequest?: SAMLRequest;
  organization?: string;
}): Promise<Session | undefined> {
  let sessionsWithHint = sessions.filter((s) => {
    if (authRequest && authRequest.hintUserId) {
      return s.factors?.user?.id === authRequest.hintUserId;
    }
    if (authRequest && authRequest.loginHint) {
      return s.factors?.user?.loginName === authRequest.loginHint;
    }
    if (samlRequest) {
      // SAML requests don't contain user hints like OIDC (hintUserId/loginHint)
      // so we return all sessions for further processing
      return true;
    }
    return true;
  });

  if (organization) {
    sessionsWithHint = sessionsWithHint.filter((s) => s.factors?.user?.organizationId === organization);
  }

  if (sessionsWithHint.length === 0) {
    return undefined;
  }

  // sort by change date descending
  sessionsWithHint.sort((a, b) => {
    const dateA = a.changeDate ? timestampDate(a.changeDate).getTime() : 0;
    const dateB = b.changeDate ? timestampDate(b.changeDate).getTime() : 0;
    return dateB - dateA;
  });

  // return the first valid session according to settings
  for (const session of sessionsWithHint) {
    if (await isSessionValid({ serviceConfig, session })) {
      return session;
    }
  }

  return undefined;
}

import "server-only";

import { getUserByID, ServiceConfig } from "@/lib/server/zitadel";
import { Duration, Timestamp, timestampDate } from "@zitadel/client";
import { Session } from "@zitadel/proto/zitadel/session/v2/session_pb";
import { LoginSettings } from "@zitadel/proto/zitadel/settings/v2/login_settings_pb";
import { AuthenticationMethodType } from "@zitadel/proto/zitadel/user/v2/user_service_pb";

export async function checkMFAFactors(
  serviceConfig: ServiceConfig,
  session: Session,
  loginSettings: LoginSettings | undefined,
  authMethods: AuthenticationMethodType[],
  organization?: string,
  requestId?: string,
) {
  const availableMultiFactors = authMethods?.filter(
    (m: AuthenticationMethodType) =>
      m === AuthenticationMethodType.TOTP ||
      m === AuthenticationMethodType.OTP_SMS ||
      m === AuthenticationMethodType.OTP_EMAIL ||
      m === AuthenticationMethodType.U2F,
  );

  const hasAuthenticatedWithPasskey = session.factors?.webAuthN?.verifiedAt && session.factors?.webAuthN?.userVerified;

  // escape further checks if user has authenticated with passkey
  if (hasAuthenticatedWithPasskey) {
    return;
  }

  // if user has not authenticated with passkey and has only one additional mfa factor, redirect to that
  if (availableMultiFactors?.length == 1) {
    const params = new URLSearchParams({
      loginName: session.factors?.user?.loginName as string,
    });

    if (requestId) {
      params.append("requestId", requestId);
    }

    if (organization || session.factors?.user?.organizationId) {
      params.append("organization", organization ?? (session.factors?.user?.organizationId as string));
    }

    const factor = availableMultiFactors[0];
    // if passkey is other method, but user selected password as alternative, perform a login
    if (factor === AuthenticationMethodType.TOTP) {
      return { redirect: `/otp/time-based?` + params };
    } else if (factor === AuthenticationMethodType.OTP_SMS) {
      return { redirect: `/otp/sms?` + params };
    } else if (factor === AuthenticationMethodType.OTP_EMAIL) {
      return { redirect: `/otp/email?` + params };
    } else if (factor === AuthenticationMethodType.U2F) {
      return { redirect: `/u2f?` + params };
    }
  } else if (availableMultiFactors?.length > 1) {
    const params = new URLSearchParams({
      loginName: session.factors?.user?.loginName as string,
    });

    if (requestId) {
      params.append("requestId", requestId);
    }

    if (organization || session.factors?.user?.organizationId) {
      params.append("organization", organization ?? (session.factors?.user?.organizationId as string));
    }

    return { redirect: `/mfa?` + params };
  } else if (shouldEnforceMFA(session, loginSettings) && !availableMultiFactors.length) {
    const params = new URLSearchParams({
      loginName: session.factors?.user?.loginName as string,
      force: "true", // this defines if the mfa is forced in the settings
      checkAfter: "true", // this defines if the check is directly made after the setup
    });

    if (session.id) {
      params.append("sessionId", session.id);
    }

    if (requestId) {
      params.append("requestId", requestId);
    }

    if (organization || session.factors?.user?.organizationId) {
      params.append("organization", organization ?? (session.factors?.user?.organizationId as string));
    }

    // TODO: provide a way to setup passkeys on mfa page?
    return { redirect: `/mfa/set?` + params };
  } else if (
    loginSettings?.mfaInitSkipLifetime &&
    (loginSettings.mfaInitSkipLifetime.nanos > 0 || loginSettings.mfaInitSkipLifetime.seconds > 0) &&
    (loginSettings?.secondFactors?.length ?? 0) > 0 &&
    !availableMultiFactors.length &&
    // a registered passkey is inherently multi-factor, so MFA is already set up
    !authMethods?.includes(AuthenticationMethodType.PASSKEY) &&
    session?.factors?.user?.id &&
    !shouldEnforceMFA(session, loginSettings)
  ) {
    let userResponse: Awaited<ReturnType<typeof getUserByID>>;
    try {
      userResponse = await getUserByID({ serviceConfig, userId: session.factors?.user?.id });
    } catch {
      console.warn("[MFA] Failed to fetch user for MFA init skip check.");
      return;
    }

    const humanUser = userResponse?.user?.type.case === "human" ? userResponse?.user.type.value : undefined;

    if (humanUser?.mfaInitSkipped) {
      const mfaInitSkippedTimestamp = timestampDate(humanUser.mfaInitSkipped);

      const mfaInitSkipLifetimeMillis =
        Number(loginSettings.mfaInitSkipLifetime.seconds) * 1000 + loginSettings.mfaInitSkipLifetime.nanos / 1000000;
      const currentTime = Date.now();
      const mfaInitSkippedTime = mfaInitSkippedTimestamp.getTime();
      const timeDifference = currentTime - mfaInitSkippedTime;

      if (!(timeDifference > mfaInitSkipLifetimeMillis)) {
        // if the time difference is smaller than the lifetime, skip the mfa setup
        return;
      }
    }

    // the user has never skipped the mfa init but we have a setting so we redirect

    const params = new URLSearchParams({
      loginName: session.factors?.user?.loginName as string,
      force: "false", // this defines if the mfa is not forced in the settings and can be skipped
      checkAfter: "true", // this defines if the check is directly made after the setup
    });

    if (session.id) {
      params.append("sessionId", session.id);
    }

    if (requestId) {
      params.append("requestId", requestId);
    }

    if (organization || session.factors?.user?.organizationId) {
      params.append("organization", organization ?? (session.factors?.user?.organizationId as string));
    }

    // TODO: provide a way to setup passkeys on mfa page?
    return { redirect: `/mfa/set?` + params };
  }
}

/**
 * Determines if MFA should be enforced based on the authentication method used and login settings
 * @param session - The current session
 * @param loginSettings - The login settings containing MFA enforcement rules
 * @returns true if MFA should be enforced, false otherwise
 */
export function shouldEnforceMFA(session: Session, loginSettings: LoginSettings | undefined): boolean {
  if (!loginSettings) {
    return false;
  }

  // Check if user authenticated with passkey (passkeys are inherently multi-factor)
  const authenticatedWithPasskey = session.factors?.webAuthN?.verifiedAt && session.factors?.webAuthN?.userVerified;

  // If user authenticated with passkey, MFA is not required regardless of settings
  if (authenticatedWithPasskey) {
    return false;
  }

  // If forceMfa is enabled, MFA is required for ALL authentication methods (except passkeys)
  if (loginSettings.forceMfa) {
    return true;
  }

  // If forceMfaLocalOnly is enabled, MFA is only required for local/password authentication
  if (loginSettings.forceMfaLocalOnly) {
    // Check if user authenticated with password (local authentication)
    const authenticatedWithPassword = !!session.factors?.password?.verifiedAt;

    // Check if user authenticated with IDP (external authentication)
    const authenticatedWithIDP = !!session.factors?.intent?.verifiedAt;

    // If user authenticated with IDP, MFA is not required for forceMfaLocalOnly
    if (authenticatedWithIDP) {
      return false;
    }

    // If user authenticated with password, MFA is required for forceMfaLocalOnly
    if (authenticatedWithPassword) {
      return true;
    }
  }

  return false;
}

const DEFAULT_CHECK_LIFETIME_MS = 24 * 60 * 60 * 1000;

/**
 * Reports whether the session has recently passed the second factor the login requires: one of the
 * user's own second factors when they have any, any second factor when the login policy enforces MFA,
 * and nothing otherwise. A user-verified passkey is multi-factor on its own.
 *
 * "Recently" is the check lifetime of the login policy: `secondFactorCheckLifetime` for TOTP, OTP-SMS,
 * OTP-Email and U2F, `multiFactorCheckLifetime` for a passkey. A factor verified longer ago does not
 * count. An unset lifetime counts as 24 hours, the default the login stores checks with. This is stricter than
 * `isSessionValid`, for actions such as a password change that must not run on a session that still
 * waits for its second factor, or whose second factor is old (for example on an unattended device).
 *
 * @param session - The session to check
 * @param loginSettings - The login settings of the user's organization
 * @param authMethods - The user's configured authentication methods
 * @param now - The current time, for tests
 * @returns true if no second factor is required or the session has recently passed one
 */
export function hasRecentlyPassedRequiredSecondFactor(
  session: Session,
  loginSettings: LoginSettings | undefined,
  authMethods: AuthenticationMethodType[],
  now: Date = new Date(),
): boolean {
  const factors = session.factors;
  const withinLifetime = (verifiedAt: Timestamp | undefined, lifetime: Duration | undefined) => {
    if (!verifiedAt) {
      return false;
    }
    // the same default the login uses when it stores the check (see updateOrCreateSession)
    const lifetimeMillis =
      lifetime && lifetime.seconds
        ? Number(lifetime.seconds) * 1000 + lifetime.nanos / 1_000_000
        : DEFAULT_CHECK_LIFETIME_MS;
    return timestampDate(verifiedAt).getTime() + lifetimeMillis > now.getTime();
  };
  const secondFactorLifetime = loginSettings?.secondFactorCheckLifetime;

  if (
    factors?.webAuthN?.userVerified &&
    withinLifetime(factors.webAuthN.verifiedAt, loginSettings?.multiFactorCheckLifetime)
  ) {
    return true;
  }

  const verifiedSecondFactors = new Map<AuthenticationMethodType, boolean>([
    [AuthenticationMethodType.TOTP, withinLifetime(factors?.totp?.verifiedAt, secondFactorLifetime)],
    [AuthenticationMethodType.OTP_SMS, withinLifetime(factors?.otpSms?.verifiedAt, secondFactorLifetime)],
    [AuthenticationMethodType.OTP_EMAIL, withinLifetime(factors?.otpEmail?.verifiedAt, secondFactorLifetime)],
    [AuthenticationMethodType.U2F, withinLifetime(factors?.webAuthN?.verifiedAt, secondFactorLifetime)],
  ]);

  const userSecondFactors = authMethods.filter((method) => verifiedSecondFactors.has(method));
  if (userSecondFactors.length > 0) {
    return userSecondFactors.some((method) => verifiedSecondFactors.get(method));
  }

  if (shouldEnforceMFA(session, loginSettings)) {
    return Array.from(verifiedSecondFactors.values()).some(Boolean);
  }

  return true;
}

"use server";

import { completeFlowOrGetUrl } from "@/lib/actions/flow";
import { isAllowedLoginName } from "@/lib/server/auth-utils";
import { getSessionCookieById, getSessionCookieByLoginName } from "@/lib/server/cookies";
import { isEnumerationProtected, loginSettingsLoader, waitUntilElapsed } from "@/lib/server/enumeration-protection";
import { isClassifiedError } from "@/lib/server/grpc/interceptors/error-classification";
import { getPublicHostWithProtocol } from "@/lib/server/host";
import { createLogger } from "@/lib/server/logger";
import { mailLinkRequestParams } from "@/lib/server/mail-request-proof";
import { recordAuthAttempt, recordAuthFailure, recordAuthSuccess } from "@/lib/server/metrics";
import { hasRecentlyPassedRequiredSecondFactor } from "@/lib/server/mfa-helper";
import { loadPasswordChangeState } from "@/lib/server/password-change";
import { getServiceConfig } from "@/lib/server/service-url";
import { createSessionAndUpdateCookie, setSessionAndUpdateCookie } from "@/lib/server/session-cookie";
import {
  checkEmailVerification,
  checkMFAFactors,
  checkPasswordChangeRequired,
  checkUserVerification,
} from "@/lib/server/verify-helper";
import {
  getLockoutSettings,
  getLoginSettings,
  getPasswordExpirySettings,
  getSession,
  getUserByID,
  listAuthenticationMethodTypes,
  passwordReset,
  searchUsers,
  ServiceConfig,
  setPassword,
  setUserPassword,
} from "@/lib/server/zitadel";
import { Code, create, Duration } from "@zitadel/client";
import { Checks, ChecksSchema } from "@zitadel/proto/zitadel/session/v2/session_service_pb";
import { LoginSettings } from "@zitadel/proto/zitadel/settings/v2/login_settings_pb";
import { User, UserState } from "@zitadel/proto/zitadel/user/v2/user_pb";
import { SetPasswordRequestSchema } from "@zitadel/proto/zitadel/user/v2/user_service_pb";
import { getTranslations } from "next-intl/server";
import { headers } from "next/headers";

const logger = createLogger("password");

type ResetPasswordCommand = {
  loginName: string;
  organization?: string;
  defaultOrganization?: string;
  requestId?: string;
};

// Long enough to cover sending the reset link, so a protected request takes the same time whether or not a link was sent.
const PROTECTED_RESET_DURATION_MS = 2000;
// Covers a failed attempt to set a password by login name.
const PROTECTED_SET_DURATION_MS = 1000;

export async function resetPassword(command: ResetPasswordCommand): Promise<{ error?: string }> {
  const start = Date.now();
  const _headers = await headers();
  const { serviceConfig } = getServiceConfig(_headers);

  const t = await getTranslations("password");

  // Resolved before the user is looked up: it may set the binding id cookie, which must not depend
  // on whether the user exists.
  const requestParams = await mailLinkRequestParams(command.requestId);

  // Get the original host that the user sees with protocol
  const hostWithProtocol = await getPublicHostWithProtocol(_headers);

  const loadLoginSettings = loginSettingsLoader(serviceConfig);
  const loginSettings = await loadLoginSettings(command.organization ?? command.defaultOrganization);

  if (!loginSettings) {
    return { error: t("errors.couldNotSendResetLink") };
  }

  if (loginSettings.hidePasswordReset) {
    return { error: t("errors.passwordResetNotAllowed") };
  }

  const ignoreUnknownUsernames = await isEnumerationProtected({
    serviceConfig,
    organization: command.organization,
    loadLoginSettings,
  });

  // While enumeration protection applies, the caller gets the same empty answer after the same
  // time, whether a link was sent, the user is unknown or sending failed.
  const done = async (sent: boolean) => {
    if (ignoreUnknownUsernames) {
      await waitUntilElapsed(start, PROTECTED_RESET_DURATION_MS);
      return {};
    }
    return sent ? {} : { error: t("errors.couldNotSendResetLink") };
  };

  const searchResult = await searchUsers({
    serviceConfig,
    searchValue: command.loginName,
    organizationId: command.organization,
    loginSettings,
  });

  if (
    !searchResult ||
    !("result" in searchResult) ||
    !searchResult.result ||
    searchResult.result.length !== 1 ||
    !searchResult.result[0].userId
  ) {
    return done(false);
  }
  const user = searchResult.result[0];

  const userLoginSettings = await loadLoginSettings(user.details?.resourceOwner);

  if (!isAllowedLoginName({ user, loginName: command.loginName, loginSettings: userLoginSettings })) {
    return done(false);
  }

  // The request may come without the organization of the user (e.g. a bare username), so the reset
  // can be offered by the settings checked above although the user's organization does not allow it.
  if (userLoginSettings?.hidePasswordReset) {
    return ignoreUnknownUsernames ? done(false) : { error: t("errors.passwordResetNotAllowed") };
  }

  const userId = user.userId;
  const basePath = process.env.NEXT_PUBLIC_BASE_PATH ?? "";

  const sent = await passwordReset({
    serviceConfig,
    userId,
    urlTemplate:
      `${hostWithProtocol}${basePath}/password/set?code={{.Code}}&userId={{.UserID}}&organization={{.OrgID}}` +
      requestParams,
  })
    .then(() => true)
    .catch((error) => {
      logger.warn("Could not send password reset link", { error });
      return false;
    });

  return done(sent);
}

export type UpdateSessionCommand = {
  loginName: string;
  organization?: string;
  defaultOrganization?: string;
  checks: Checks;
  requestId?: string;
};

/**
 * True if the API rejected the credentials of a password check, as opposed to the session being unusable.
 * A wrong password and a locked user come with CredentialsCheckError details, which
 * `setSessionAndUpdateCookie` rethrows as an object carrying `failedAttempts` (0 for a user that
 * was locked without failed attempts). A wrong password is always `InvalidArgument`,
 * also if those details are missing.
 */
function isCredentialsRejection(error: unknown): boolean {
  if (!error || typeof error !== "object") {
    return false;
  }
  return "failedAttempts" in error || (isClassifiedError(error) && error.code === Code.InvalidArgument);
}

/**
 * True if the session of a cookie entry still belongs to the user the login name stands for.
 *
 * The cookie finds a session by the login name the user had when the entry was written. The
 * user can have been renamed since and the name be taken by another user. The API returns the
 * current login name of the session's user, which tells the two apart before the password is
 * checked: on the session of the former owner it would be checked against the wrong account
 * and count as a failed attempt there.
 *
 * A session that cannot be read is not used either, and neither is one the API returns with
 * another login name of the same user (a user can have several). The caller then looks the
 * user up by the login name and signs in with a new session, as without a session in the cookie.
 */
async function isSessionOfLoginName(
  serviceConfig: ServiceConfig,
  sessionCookie: { id: string; token: string },
  loginName: string,
): Promise<boolean> {
  try {
    const { session } = await getSession({
      serviceConfig,
      sessionId: sessionCookie.id,
      sessionToken: sessionCookie.token,
    });
    return session?.factors?.user?.loginName === loginName;
  } catch {
    logger.warn("[Password] Could not read the session of the cookie");
    return false;
  }
}

export async function sendPassword(
  command: UpdateSessionCommand,
): Promise<{ error: string } | { redirect: string } | { samlData: { url: string; fields: Record<string, string> } }> {
  const _headers = await headers();
  const { serviceConfig } = getServiceConfig(_headers);
  const t = await getTranslations("password");

  recordAuthAttempt("password", command.organization);

  // same source as sendLoginname, which decided whether this step is shown for an unknown user
  const loadLoginSettings = loginSettingsLoader(serviceConfig);
  const ignoreUnknownUsernames = await isEnumerationProtected({
    serviceConfig,
    organization: command.organization,
    loadLoginSettings,
  });

  // A failed check. While enumeration protection applies, the caller only ever learns that the
  // login failed, as for an unknown user with a wrong password.
  const fail = (reason: string, messageKey: string) => {
    recordAuthFailure("password", reason, command.organization);
    return { error: t(ignoreUnknownUsernames ? "errors.failedToAuthenticateNoLimit" : messageKey) };
  };

  // A password check that failed, on the existing or on a new session.
  const failPasswordCheck = async (error: unknown) => {
    const failedAttempts =
      error && typeof error === "object" && "failedAttempts" in error ? Number(error.failedAttempts) : undefined;

    if (!failedAttempts) {
      return fail("session_creation_failed", "errors.couldNotCreateSessionForUser");
    }
    if (ignoreUnknownUsernames) {
      return fail("invalid_password", "errors.failedToAuthenticateNoLimit");
    }
    recordAuthFailure("password", "invalid_password", command.organization);
    const lockoutSettings = await getLockoutSettings({ serviceConfig, orgId: command.organization });

    const hasLimit = lockoutSettings?.maxPasswordAttempts !== undefined && lockoutSettings?.maxPasswordAttempts > BigInt(0);
    const locked = hasLimit && failedAttempts >= lockoutSettings?.maxPasswordAttempts;
    const messageKey = hasLimit ? "errors.failedToAuthenticate" : "errors.failedToAuthenticateNoLimit";

    return {
      error: t(messageKey, {
        failedAttempts,
        maxPasswordAttempts: hasLimit ? String(lockoutSettings?.maxPasswordAttempts ?? 0) : "?",
        lockoutMessage: locked ? t("errors.accountLockedContactAdmin") : "",
      }),
    };
  };

  let sessionCookie = await getSessionCookieByLoginName({
    loginName: command.loginName,
    organization: command.organization,
  });

  if (sessionCookie && !(await isSessionOfLoginName(serviceConfig, sessionCookie, command.loginName))) {
    // the user is looked up by the login name instead, as without a session in the cookie
    sessionCookie = undefined;
  }

  let session;
  let user: User | undefined;
  let loginSettingsByContext: LoginSettings | undefined;
  let loginSettingsByUser: LoginSettings | undefined;

  // Perform policy check on context settings first if available, or fetch them if needed
  if (!sessionCookie) {
    if (!loginSettingsByContext) {
      loginSettingsByContext = await loadLoginSettings(command.organization ?? command.defaultOrganization);
    }

    if (loginSettingsByContext && !loginSettingsByContext.allowLocalAuthentication) {
      recordAuthFailure("password", "local_auth_not_allowed", command.organization);
      return { error: t("errors.localAuthenticationNotAllowed") };
    }
  }

  if (sessionCookie) {
    try {
      loginSettingsByUser = await loadLoginSettings(sessionCookie.organization);

      if (loginSettingsByUser) {
        if (!loginSettingsByUser.allowLocalAuthentication) {
          recordAuthFailure("password", "local_auth_not_allowed", command.organization);
          return { error: t("errors.localAuthenticationNotAllowed") };
        }

        let lifetime = loginSettingsByUser.passwordCheckLifetime;

        if (!lifetime || !lifetime.seconds) {
          logger.warn("No password lifetime provided, defaulting to 24 hours");
          lifetime = {
            seconds: BigInt(60 * 60 * 24), // default to 24 hours
            nanos: 0,
          } as Duration;
        }

        session = await setSessionAndUpdateCookie({
          recentCookie: sessionCookie,
          // Only the password check: any other check the caller sends would get the password check lifetime.
          checks: create(ChecksSchema, {
            password: { password: command.checks.password?.password },
          }),
          requestId: command.requestId,
          lifetime,
        });
      } else {
        // Force fallback if settings can't be loaded
        throw new Error("Could not load login settings");
      }
    } catch (error) {
      // Every password check counts towards the lockout policy, so a password the API rejected
      // on the existing session must not be checked a second time on a new session.
      if (isCredentialsRejection(error)) {
        // same answer as on a new session, where the password is not checked without these settings
        if (!(await loadLoginSettings(command.organization ?? command.defaultOrganization))) {
          recordAuthFailure("password", "settings_unavailable", command.organization);
          return { error: t("errors.couldNotVerifyPassword") };
        }

        return failPasswordCheck(error);
      }

      logger.warn("[Password] Could not update session");
      // The session can no longer be used (terminated, expired, removed, ...),
      // we fall back to creating a new session.
      sessionCookie = undefined;
      session = undefined;
    }
  }

  if (!sessionCookie) {
    if (!loginSettingsByContext) {
      loginSettingsByContext = await loadLoginSettings(command.organization ?? command.defaultOrganization);
    }

    // Force fallback if settings can't be loaded
    if (!loginSettingsByContext) {
      recordAuthFailure("password", "settings_unavailable", command.organization);
      return { error: t("errors.couldNotVerifyPassword") };
    }

    const searchResult = await searchUsers({
      serviceConfig,
      searchValue: command.loginName,
      organizationId: command.organization,
      loginSettings: loginSettingsByContext,
    });

    if (
      searchResult &&
      "result" in searchResult &&
      searchResult.result &&
      searchResult.result.length === 1 &&
      searchResult.result[0].userId
    ) {
      user = searchResult.result[0];

      const userLoginSettings = await loadLoginSettings(user.details?.resourceOwner);

      if (!userLoginSettings) {
        return fail("settings_unavailable", "errors.couldNotVerifyPassword");
      }
      if (!userLoginSettings.allowLocalAuthentication) {
        return fail("local_auth_not_allowed", "errors.localAuthenticationNotAllowed");
      }
      loginSettingsByUser = userLoginSettings;

      // recheck login settings after user discovery, as the search might have been done without org scope
      if (!isAllowedLoginName({ user, loginName: command.loginName, loginSettings: userLoginSettings })) {
        return fail("login_name_mismatch", "errors.couldNotVerifyPassword");
      }

      const checks = create(ChecksSchema, {
        user: { search: { case: "userId", value: user.userId } },
        password: { password: command.checks.password?.password },
      });

      try {
        const result = await createSessionAndUpdateCookie({
          checks,
          requestId: command.requestId,
          lifetime: loginSettingsByContext?.passwordCheckLifetime,
        });
        session = result.session;
        sessionCookie = result.sessionCookie;
      } catch (error) {
        return failPasswordCheck(error);
      }
    } else {
      return fail("user_not_found", "errors.couldNotVerifyPassword");
    }
  }

  if (!session?.factors?.user?.id) {
    return fail("session_invalid", "errors.couldNotCreateSessionForUser");
  }

  if (!user) {
    const userResponse = await getUserByID({ serviceConfig, userId: session?.factors?.user?.id });
    if (!userResponse.user) {
      recordAuthFailure("password", "user_not_found", command.organization);
      return { error: t("errors.userNotFound") };
    }
    user = userResponse.user;
  }

  if (!session?.factors?.user?.id || !sessionCookie) {
    return fail("session_invalid", "errors.couldNotCreateSessionForUser");
  }

  if (!loginSettingsByUser) {
    loginSettingsByUser = await loadLoginSettings(
      command.organization ?? session.factors?.user?.organizationId ?? command.defaultOrganization,
    );
  }

  const humanUser = user.type.case === "human" ? user.type.value : undefined;

  const expirySettings = await getPasswordExpirySettings({
    serviceConfig,
    orgId: command.organization ?? session.factors?.user?.organizationId,
  });

  // throw error if user is in initial state here and do not continue
  if (user.state === UserState.INITIAL) {
    recordAuthFailure("password", "user_initial_state", command.organization);
    return { error: t("errors.initialUserNotSupported") };
  }

  // check to see if user was verified
  const emailVerificationCheck = await checkEmailVerification(session, humanUser, command.organization, command.requestId);

  if (emailVerificationCheck?.redirect) {
    return emailVerificationCheck;
  }

  // if password, check if user has MFA methods
  let authMethods;
  if (command.checks && command.checks.password && session.factors?.user?.id) {
    const response = await listAuthenticationMethodTypes({ serviceConfig, userId: session.factors.user.id });
    if (response.authMethodTypes && response.authMethodTypes.length) {
      authMethods = response.authMethodTypes;
    }
  }

  if (!authMethods) {
    recordAuthFailure("password", "no_auth_methods", command.organization);
    return { error: t("errors.couldNotVerifyPassword") };
  }

  const mfaFactorCheck = await checkMFAFactors(
    serviceConfig,
    session,
    loginSettingsByUser,
    authMethods,
    command.organization,
    command.requestId,
  );

  if (mfaFactorCheck?.redirect) {
    return mfaFactorCheck;
  }

  // ask for a required password change only after the second factor: the change page must not be
  // reachable with the password alone. After a second factor, completing the flow asks for it.
  const passwordChangedCheck = checkPasswordChangeRequired(
    expirySettings,
    session,
    humanUser,
    command.organization,
    command.requestId,
  );

  if (passwordChangedCheck?.redirect) {
    return passwordChangedCheck;
  }

  let result: Awaited<ReturnType<typeof completeFlowOrGetUrl>>;

  if (command.requestId && session.id) {
    // OIDC/SAML flow
    logger.info("Password auth: OIDC/SAML flow with requestId:", { requestId: command.requestId, sessionId: session.id });
    result = await completeFlowOrGetUrl(
      {
        sessionId: session.id,
        requestId: command.requestId,
        organization: command.organization ?? session.factors?.user?.organizationId,
      },
      loginSettingsByUser?.defaultRedirectUri,
    );
  } else {
    // Regular flow (no requestId)
    logger.info("Password auth: Regular flow with loginName:", { loginName: session.factors.user.loginName });
    result = await completeFlowOrGetUrl(
      {
        loginName: session.factors.user.loginName,
        organization: session.factors?.user?.organizationId,
      },
      loginSettingsByUser?.defaultRedirectUri,
    );
  }

  if (result && typeof result === "object") {
    if ("redirect" in result) {
      recordAuthSuccess("password", command.organization);
    } else if ("error" in result) {
      recordAuthFailure("password", "flow_error", command.organization);
    }
    return result;
  }

  recordAuthFailure("password", "navigation_failed", command.organization);
  return { error: "Authentication completed but navigation failed" };
}

type ChangePasswordCommand = {
  code?: string;
  /** from the link of the reset mail or the caller's own session */
  userId?: string;
  /** used without a userId: the user is looked up here, so the page never has to tell who it is */
  loginName?: string;
  password: string;
  organization?: string;
  defaultOrganization?: string;
};

// this function lets users with code set a password or users with valid User Verification Check
export async function changePassword(command: ChangePasswordCommand) {
  const start = Date.now();
  const _headers = await headers();
  const { serviceConfig } = getServiceConfig(_headers);
  const t = await getTranslations("password");

  // Without a userId the caller only knows a login name: every failure then looks the same and
  // takes the same time, whether the user is unknown or the code is wrong.
  const byLoginName = !command.userId;
  const failByLoginName = async () => {
    await waitUntilElapsed(start, PROTECTED_SET_DURATION_MS);
    return { error: t("set.errors.couldNotSetPassword") };
  };

  let user: User | undefined;
  if (command.userId) {
    user = (await getUserByID({ serviceConfig, userId: command.userId })).user;

    if (!user || user.userId !== command.userId) {
      if (await isEnumerationProtected({ serviceConfig, organization: command.organization })) {
        return { error: t("set.errors.couldNotSetPassword") };
      }
      return { error: t("errors.couldNotSendResetLink") };
    }
  } else {
    // same lookup as resetPassword, which sent the code
    const loginSettings = await getLoginSettings({
      serviceConfig,
      organization: command.organization ?? command.defaultOrganization,
    });
    const searchResult =
      loginSettings && command.loginName
        ? await searchUsers({
            serviceConfig,
            searchValue: command.loginName,
            organizationId: command.organization,
            loginSettings,
          })
        : undefined;

    if (searchResult && "result" in searchResult && searchResult.result?.length === 1) {
      user = searchResult.result[0];
    }

    if (!user?.userId) {
      return failByLoginName();
    }
  }
  const userId = user.userId;

  if (user.state === UserState.INITIAL) {
    return byLoginName ? failByLoginName() : { error: t("errors.userInitialStateNotSupported") };
  }

  // check if the user has no password set in order to set a password
  if (!command.code) {
    const authmethods = await listAuthenticationMethodTypes({ serviceConfig, userId });

    // if the user has no authmethods set, we need to check if the user was verified
    if (authmethods.authMethodTypes.length !== 0) {
      return byLoginName ? failByLoginName() : { error: t("errors.codeOrVerificationRequired") };
    }

    // check if a verification was done earlier
    const hasValidUserVerificationCheck = await checkUserVerification(user.userId);

    if (!hasValidUserVerificationCheck) {
      return byLoginName ? failByLoginName() : { error: t("errors.verificationRequired") };
    }
  }

  if (!byLoginName) {
    return setUserPassword({ serviceConfig, userId, password: command.password, code: command.code });
  }

  const result = await setUserPassword({ serviceConfig, userId, password: command.password, code: command.code }).catch(
    (error) => {
      logger.warn("Could not set password", { error });
      return { error };
    },
  );

  return "error" in result ? failByLoginName() : result;
}

type CheckSessionAndSetPasswordCommand = {
  sessionId: string;
  currentPassword: string;
  password: string;
  organization?: string;
  requestId?: string;
};

export async function checkSessionAndSetPassword({
  sessionId,
  currentPassword,
  password,
  organization,
  requestId,
}: CheckSessionAndSetPasswordCommand): Promise<
  { error: string } | { redirect: string } | { samlData: { url: string; fields: Record<string, string> } }
> {
  const _headers = await headers();
  const { serviceConfig } = getServiceConfig(_headers);
  const t = await getTranslations("password");

  const sessionCookie = await getSessionCookieById({ sessionId });

  if (!sessionCookie) {
    return { error: "Could not load session cookie" };
  }

  let session;
  try {
    const sessionResponse = await getSession({
      serviceConfig,
      sessionId: sessionCookie.id,
      sessionToken: sessionCookie.token,
    });
    session = sessionResponse.session;
  } catch (error) {
    logger.error("Error getting session:", { error });
    return { error: "Could not load session" };
  }

  if (!session || !session.factors?.user?.id) {
    return { error: t("errors.couldNotLoadSession") };
  }

  const loginSettings = await getLoginSettings({
    serviceConfig,
    organization: sessionCookie.organization,
  });

  // the session cookie carries the user's organization, so these are the user's org settings
  if (loginSettings && !loginSettings.allowLocalAuthentication) {
    return { error: t("errors.localAuthenticationNotAllowed") };
  }

  // The current password alone must not be enough to change it: the login only offers the change to a
  // user who must change their password, and only once the session recently passed the second factor.
  // Without this, anyone who knows the password could change it while the login waits for the second
  // factor, or on a session whose second factor is old. A failed lookup refuses the change.
  const userId = session.factors.user.id;
  let mayChangePassword = false;
  try {
    const [changeState, authMethodsResponse] = await Promise.all([
      loadPasswordChangeState({ serviceConfig, userId, orgId: sessionCookie.organization }),
      listAuthenticationMethodTypes({ serviceConfig, userId }),
    ]);

    mayChangePassword =
      changeState.required &&
      hasRecentlyPassedRequiredSecondFactor(session, loginSettings, authMethodsResponse.authMethodTypes ?? []);
  } catch (error) {
    logger.error("Could not check whether the password may be changed", { error });
  }

  if (!mayChangePassword) {
    return { error: t("errors.sessionNotValid") };
  }

  let lifetime = loginSettings?.passwordCheckLifetime;
  if (!lifetime || !lifetime.seconds) {
    lifetime = {
      seconds: BigInt(60 * 60 * 24),
      nanos: 0,
    } as Duration;
  }

  const checks = create(ChecksSchema, {
    password: { password: currentPassword },
  });

  try {
    await setSessionAndUpdateCookie({
      recentCookie: sessionCookie,
      checks,
      lifetime,
      requestId: sessionCookie.requestId,
    });
  } catch (error: any) {
    if ("failedAttempts" in error && error.failedAttempts) {
      if (loginSettings?.ignoreUnknownUsernames) {
        return { error: t("errors.failedToAuthenticateNoLimit") };
      }
      const lockoutSettings = await getLockoutSettings({ serviceConfig, orgId: sessionCookie.organization });

      const hasLimit =
        lockoutSettings?.maxPasswordAttempts !== undefined && lockoutSettings?.maxPasswordAttempts > BigInt(0);
      const locked = hasLimit && error.failedAttempts >= lockoutSettings?.maxPasswordAttempts;
      const messageKey = hasLimit ? "errors.failedToAuthenticate" : "errors.failedToAuthenticateNoLimit";

      return {
        error: t(messageKey, {
          failedAttempts: error.failedAttempts,
          maxPasswordAttempts: hasLimit ? String(lockoutSettings?.maxPasswordAttempts ?? 0) : "?",
          lockoutMessage: locked ? t("errors.accountLockedContactAdmin") : "",
        }),
      };
    }
    if (loginSettings?.ignoreUnknownUsernames) {
      return { error: t("change.errors.couldNotVerifyPassword") };
    }
    return { error: t("change.errors.currentPasswordInvalid") };
  }

  const payload = create(SetPasswordRequestSchema, {
    userId: session.factors.user.id,
    newPassword: {
      password,
    },
  });

  try {
    await setPassword({ serviceConfig, payload });
  } catch (error) {
    // throw error if failed precondition (ex. User is not yet initialized)
    if (isClassifiedError(error) && error.code === Code.FailedPrecondition && error.message) {
      return { error: t("errors.failedPrecondition") };
    }
    return { error: "Could not set password" };
  }

  // The change was the last step of the login: check the new password on the same session, which keeps
  // the second factor this action has just confirmed as recent, and complete the flow. Asking for the
  // second factor again is left to a new login.
  let updatedSession;
  try {
    updatedSession = await setSessionAndUpdateCookie({
      recentCookie: sessionCookie,
      checks: create(ChecksSchema, { password: { password } }),
      lifetime,
      requestId,
    });
  } catch (error) {
    logger.error("Could not check the new password on the session", { error });
    return { error: t("change.errors.couldNotVerifyPassword") };
  }

  const userOrganization = organization ?? updatedSession?.factors?.user?.organizationId;
  if (requestId && updatedSession?.id) {
    return completeFlowOrGetUrl(
      { sessionId: updatedSession.id, requestId, organization: userOrganization },
      loginSettings?.defaultRedirectUri,
    );
  }
  return completeFlowOrGetUrl(
    { loginName: session.factors.user.loginName, organization: userOrganization },
    loginSettings?.defaultRedirectUri,
  );
}

"use server";

import { idpTypeToIdentityProviderType, idpTypeToSlug } from "@/lib/idp";
import { isAllowedLoginName } from "@/lib/server/auth-utils";
import { addIdpFlowProof } from "@/lib/server/fingerprint";
import { isClassifiedError } from "@/lib/server/grpc/interceptors/error-classification";
import { createLogger } from "@/lib/server/logger";
import { create } from "@zitadel/client";
import { ChecksSchema } from "@zitadel/proto/zitadel/session/v2/session_service_pb";
import { AuthenticationMethodType } from "@zitadel/proto/zitadel/user/v2/user_service_pb";
import { getTranslations } from "next-intl/server";
import { headers } from "next/headers";

import { getPublicHost } from "@/lib/server/host";
import { getServiceConfig } from "@/lib/server/service-url";
import { createSessionAndUpdateCookie } from "@/lib/server/session-cookie";
import { trySendVerification } from "@/lib/server/verification-email";
import {
  getActiveIdentityProviders,
  getIDPByID,
  getLoginSettings,
  getOrgsByDomain,
  listAuthenticationMethodTypes,
  listIDPLinks,
  searchUsers,
  SearchUsersCommand,
  startIdentityProviderFlow,
} from "@/lib/server/zitadel";
import { Session } from "@zitadel/proto/zitadel/session/v2/session_pb";
import { LoginSettings, PasskeysType } from "@zitadel/proto/zitadel/settings/v2/login_settings_pb";
import { IDPLink } from "@zitadel/proto/zitadel/user/v2/idp_pb";
import { UserState } from "@zitadel/proto/zitadel/user/v2/user_pb";

const logger = createLogger("loginname");

export type SendLoginnameCommand = {
  loginName: string;
  requestId?: string;
  organization?: string;
  defaultOrganization?: string;
  suffix?: string;
};

const ORG_SUFFIX_REGEX = /(?<=@)(.+)/;

export async function sendLoginname(command: SendLoginnameCommand) {
  const _headers = await headers();
  const { serviceConfig } = getServiceConfig(_headers);

  const t = await getTranslations("loginname");

  const loginSettingsByContext = await getLoginSettings({ serviceConfig, organization: command.organization });

  if (!loginSettingsByContext) {
    return { error: t("errors.couldNotGetLoginSettings") };
  }

  // Single source of truth for enumeration protection, derived server-side from the
  // request-context login settings (sendLoginname is a public server action, so a
  // client-supplied flag must not be trusted). It gates session creation and the
  // loginName exposed in redirect URLs, keeping known and unknown users
  // indistinguishable while protection applies.
  const ignoreUnknownUsernames = !!loginSettingsByContext.ignoreUnknownUsernames;

  // Organization discovery by the domain of the login name. It depends on the entered login
  // name only, so known and unknown users resolve to the same organization.
  let discovery: Promise<{ organization: string; loginSettings: LoginSettings } | undefined> | undefined;
  const discoverOrganization = () => {
    discovery ??= (async () => {
      const suffix = ORG_SUFFIX_REGEX.exec(command.loginName ?? "")?.[1];
      if (!suffix) {
        return undefined;
      }

      // this just returns orgs where the suffix is set as the Organization Domain
      const orgs = await getOrgsByDomain({ serviceConfig, domain: suffix });
      const organization = orgs.result && orgs.result.length === 1 ? orgs.result[0].id : undefined;
      if (!organization) {
        logger.debug("No single org found for discovery");
        return undefined;
      }

      const loginSettings = await getLoginSettings({ serviceConfig, organization });
      if (!loginSettings?.allowDomainDiscovery) {
        logger.debug("Org does not allow domain discovery");
        return undefined;
      }

      return { organization, loginSettings };
    })();

    return discovery;
  };

  const passwordStep = (loginName: string, organization?: string) => {
    const params = new URLSearchParams({ loginName });

    if (command.requestId) {
      params.append("requestId", command.requestId);
    }

    if (organization) {
      params.append("organization", organization);
    }

    return { redirect: "/password?" + params };
  };

  // The answer for an unknown user, and for every known user that must not be told apart from
  // one: the given error, or the password step while enumeration protection applies. That
  // redirect must not depend on anything but the request.
  const answerAsUnknownUser = async (messageKey: Parameters<typeof t>[0] = "errors.userNotFound") => {
    if (!ignoreUnknownUsernames) {
      return { error: t(messageKey) };
    }

    logger.debug("ignoreUnknownUsernames is true, redirecting to password");
    return passwordStep(command.loginName, command.organization ?? (await discoverOrganization())?.organization);
  };

  let searchUsersRequest: SearchUsersCommand = {
    serviceConfig,
    searchValue: command.loginName,
    organizationId: command.organization,
    loginSettings: loginSettingsByContext,
    suffix: command.suffix,
  };

  const searchResult = await searchUsers(searchUsersRequest);

  // Safety check: ensure searchResult is defined
  if (!searchResult) {
    logger.error("searchUsers returned undefined or null");
    return { error: t("errors.couldNotSearchUsers") };
  }

  if ("error" in searchResult && searchResult.error) {
    logger.debug("searchUsers returned error, returning early", { error: searchResult.error });
    // e.g. more than one user matches: an unknown user would never get this error
    return ignoreUnknownUsernames ? answerAsUnknownUser() : searchResult;
  }

  if (!("result" in searchResult)) {
    logger.debug("searchUsers has no result field");
    return { error: t("errors.couldNotSearchUsers") };
  }

  const { result: potentialUsers } = searchResult;

  // Additional safety check: treat undefined result as empty array
  const users = potentialUsers ?? [];

  if (users.length === 0) {
    logger.debug("No users found, will proceed with org discovery");
  }

  // With an org domain suffix the user types only the local part, so put the
  // login name back together for the checks below and for the IdP login hint.
  const concatLoginname = command.suffix ? `${command.loginName}@${command.suffix}` : command.loginName;

  const redirectUserToIDP = async (userId?: string, organization?: string) => {
    // If userId is provided, check for user-specific IDP links first
    let identityProviders: IDPLink[] = [];
    if (userId) {
      identityProviders = await listIDPLinks({ serviceConfig, userId }).then((resp) => {
        return resp.result;
      });
    }

    // If no IDP links exist for the user (or no userId provided), try to get active IDPs from the organization
    if (identityProviders.length === 0) {
      const activeIdps = await getActiveIdentityProviders({ serviceConfig, orgId: organization }).then((resp) => {
        return resp.identityProviders.filter((idp) => idp.options?.isAutoCreation || idp.options?.isCreationAllowed);
      });

      // If exactly one active IDP exists in the organization, redirect to it
      if (activeIdps.length === 1) {
        const _headers = await headers();
        const { serviceConfig } = getServiceConfig(_headers);
        const host = getPublicHost(_headers);

        const identityProviderType = activeIdps[0].type;
        const provider = idpTypeToSlug(identityProviderType);

        const params = new URLSearchParams();

        if (userId) {
          params.set("userId", userId);
        }

        if (command.requestId) {
          params.set("requestId", command.requestId);
        }

        if (organization) {
          params.set("organization", organization);
        }

        await addIdpFlowProof(params);

        const basePath = process.env.NEXT_PUBLIC_BASE_PATH ?? "";

        if (provider === "ldap") {
          params.set("idpId", activeIdps[0].id);
          return { redirect: `/idp/ldap?${params}` };
        }

        const response = await startIdentityProviderFlow({
          serviceConfig,
          idpId: activeIdps[0].id,
          urls: {
            successUrl:
              `${host.includes("localhost") ? "http://" : "https://"}${host}${basePath}/idp/${provider}/process?` +
              new URLSearchParams(params),
            failureUrl:
              `${host.includes("localhost") ? "http://" : "https://"}${host}${basePath}/idp/${provider}/failure?` +
              new URLSearchParams(params),
            loginHint: concatLoginname,
          },
        });

        if (!response || !response.url) {
          return { error: t("errors.couldNotStartIDPFlow") };
        }

        if (response.fields) {
          return { samlData: { url: response.url, fields: response.fields } };
        }

        return { redirect: response.url };
      }
    }

    if (identityProviders.length === 1) {
      const _headers = await headers();
      const { serviceConfig } = getServiceConfig(_headers);
      const host = getPublicHost(_headers);

      const identityProviderId = identityProviders[0].idpId;

      const idp = await getIDPByID({ serviceConfig, id: identityProviderId });

      const idpType = idp?.type;

      if (!idp || !idpType) {
        throw new Error(t("errors.couldNotFindIdentityProvider"));
      }

      const identityProviderType = idpTypeToIdentityProviderType(idpType);
      const provider = idpTypeToSlug(identityProviderType);

      const params = new URLSearchParams();

      if (userId) {
        params.set("userId", userId);
      }

      if (command.requestId) {
        params.set("requestId", command.requestId);
      }

      if (organization) {
        params.set("organization", organization);
      }

      await addIdpFlowProof(params);

      const basePath = process.env.NEXT_PUBLIC_BASE_PATH ?? "";

      if (provider === "ldap") {
        params.set("idpId", idp.id);
        return { redirect: `/idp/ldap?${params}` };
      }

      const response = await startIdentityProviderFlow({
        serviceConfig,
        idpId: idp.id,
        urls: {
          successUrl:
            `${host.includes("localhost") ? "http://" : "https://"}${host}${basePath}/idp/${provider}/process?` +
            new URLSearchParams(params),
          failureUrl:
            `${host.includes("localhost") ? "http://" : "https://"}${host}${basePath}/idp/${provider}/failure?` +
            new URLSearchParams(params),
          // The user is already linked to this IdP, so prefer the username the
          // IdP knows the user by over the ZITADEL login name (same as Login V1).
          loginHint: identityProviders[0].userName || concatLoginname,
        },
      });

      if (!response || !response.url) {
        return { error: t("errors.couldNotStartIDPFlow") };
      }

      if (response.fields) {
        return { samlData: { url: response.url, fields: response.fields } };
      }

      return { redirect: response.url };
    }
  };

  // Used when the user has more than one identity provider and none can be picked automatically.
  const redirectToIDPSelection = (organization?: string) => {
    const params = new URLSearchParams();

    if (command.requestId) {
      params.set("requestId", command.requestId);
    }

    if (organization) {
      params.set("organization", organization);
    }

    return { redirect: "/idp?" + params };
  };

  if (users.length > 1) {
    logger.debug("multiple users found, returning error");
    return answerAsUnknownUser("errors.moreThanOneUserFound");
  } else if (users.length == 1 && users[0].userId) {
    const user = users[0];
    const userId = users[0].userId;

    const userLoginSettings = await getLoginSettings({ serviceConfig, organization: user.details?.resourceOwner });

    const humanUser = users[0].type.case === "human" ? users[0].type.value : undefined;

    // recheck login settings after user discovery, as the search might have been done without org scope
    if (
      !isAllowedLoginName({
        user,
        loginName: command.loginName,
        preferredLoginName: concatLoginname,
        loginSettings: userLoginSettings,
      })
    ) {
      return answerAsUnknownUser();
    }

    const createSession = () =>
      createSessionAndUpdateCookie({
        checks: create(ChecksSchema, {
          user: { search: { case: "userId", value: userId } },
        }),
        requestId: command.requestId,
      }).catch((error) => {
        if (isClassifiedError(error) && error.message?.includes("Errors.User.NotActive")) {
          return { error: t("errors.userNotActive") };
        }
        throw error;
      });

    // Only create a session (and its cookie) up front when enumeration protection does not
    // apply: with protection on, known and unknown users must be indistinguishable,
    // and the /password page must not be able to tell the difference either.
    let session: Session | undefined;
    if (!ignoreUnknownUsernames) {
      const sessionOrError = await createSession();

      if ("error" in sessionOrError) {
        return sessionOrError;
      }

      session = sessionOrError.session;
    }

    if (session && !session.factors?.user?.id) {
      return { error: t("errors.couldNotCreateSession") };
    }

    // TODO: check if handling of userstate INITIAL is needed
    if (user.state === UserState.INITIAL) {
      return answerAsUnknownUser("errors.initialUserNotSupported");
    }

    // Resolve organization from command or session
    let organization = command.organization ?? session?.factors?.user?.organizationId ?? user.details?.resourceOwner;

    if (ignoreUnknownUsernames) {
      organization = command.organization ?? (await discoverOrganization())?.organization;
    }

    // With enumeration protection exactly what an unknown user gets. Without it the login name of
    // the session, so the next page can match the session cookie.
    const toPasswordStep = () =>
      ignoreUnknownUsernames
        ? answerAsUnknownUser()
        : passwordStep(session?.factors?.user?.loginName ?? user.preferredLoginName, organization);

    // The passkey page requests its challenge on a session. Sending the user there already tells
    // that the user exists, so the session is created here even while enumeration protection
    // applies, instead of letting the passkey page create one from a bare login name.
    const passkeyParams = async () => {
      if (!session) {
        const sessionOrError = await createSession();
        if ("error" in sessionOrError) {
          return sessionOrError;
        }
        session = sessionOrError.session;
      }

      const sessionUser = session.factors?.user;
      if (!sessionUser?.loginName) {
        return { error: t("errors.couldNotCreateSession") };
      }

      const params = new URLSearchParams({ loginName: sessionUser.loginName });

      if (command.requestId) {
        params.append("requestId", command.requestId);
      }

      // the session cookie is looked up by login name and organization of the user
      const passkeyOrganization = command.organization ?? sessionUser.organizationId;
      if (passkeyOrganization) {
        params.append("organization", passkeyOrganization);
      }

      return { params };
    };

    const methods = await listAuthenticationMethodTypes({
      serviceConfig,
      userId: session?.factors?.user?.id ?? userId,
    });

    const hasPrimaryMethod =
      methods.authMethodTypes?.some(
        (m: AuthenticationMethodType) =>
          m === AuthenticationMethodType.PASSWORD ||
          m === AuthenticationMethodType.PASSKEY ||
          m === AuthenticationMethodType.IDP,
      ) ?? false;

    // always resend invite or setup email if user has no primary auth method set
    if (!hasPrimaryMethod) {
      // no mail and no verification step for a user an unknown one could be told apart from
      if (ignoreUnknownUsernames) {
        return answerAsUnknownUser();
      }

      logger.debug("humanUser.email?.isVerified", {
        isVerified: humanUser?.email?.isVerified,
      });

      // If the user's email is not verified, they likely already have a code from the
      // initial verification email. Auto-sending a new one here invalidates their existing code
      // and causes confusion. Only auto-send if the email is already verified.
      const shouldSend = humanUser?.email?.isVerified === true;

      const codeSent = shouldSend
        ? await trySendVerification({
            userId: session?.factors?.user?.id ?? user.userId,
            isInvite: true,
            requestId: command.requestId,
          })
        : false;

      const params = new URLSearchParams({
        loginName: (session?.factors?.user?.loginName ?? user.preferredLoginName) as string,
        invite: "true", // always send invite code if user has no primary auth method
      });

      if (codeSent) {
        params.append("codeSent", "true");
      }

      if (command.requestId) {
        params.append("requestId", command.requestId);
      }

      if (organization) {
        params.append("organization", organization);
      }

      return { redirect: `/verify?` + params };
    }

    if (methods.authMethodTypes.length == 1) {
      const method = methods.authMethodTypes[0];
      switch (method) {
        case AuthenticationMethodType.PASSWORD: // user has only password as auth method
          if (!userLoginSettings?.allowLocalAuthentication) {
            // Check if user has IDPs available as alternative, that could eventually be used to register/link.
            const idpResp = await redirectUserToIDP(userId, organization);
            if (idpResp?.redirect) {
              return idpResp;
            }

            return answerAsUnknownUser("errors.localAuthenticationNotAllowed");
          }

          return toPasswordStep();

        case AuthenticationMethodType.PASSKEY: // AuthenticationMethodType.AUTHENTICATION_METHOD_TYPE_PASSKEY
          if (userLoginSettings?.passkeysType === PasskeysType.NOT_ALLOWED || !userLoginSettings?.allowLocalAuthentication) {
            return answerAsUnknownUser("errors.passkeysNotAllowed");
          }

          {
            const passkey = await passkeyParams();
            if ("error" in passkey) {
              return passkey;
            }

            return { redirect: "/passkey?" + passkey.params };
          }

        case AuthenticationMethodType.IDP: {
          const resp = await redirectUserToIDP(userId, organization);

          if (resp?.error) {
            return { error: resp.error };
          }

          // no single identity provider could be resolved, let the user choose one
          return resp ?? redirectToIDPSelection(organization);
        }
      }
    } else {
      // prefer passkey in favor of other methods
      if (
        methods.authMethodTypes.includes(AuthenticationMethodType.PASSKEY) &&
        userLoginSettings?.passkeysType !== PasskeysType.NOT_ALLOWED &&
        userLoginSettings?.allowLocalAuthentication
      ) {
        const passkey = await passkeyParams();
        if ("error" in passkey) {
          return passkey;
        }

        // show alternative password option only if allowed
        passkey.params.set(
          "altPassword",
          `${methods.authMethodTypes.includes(AuthenticationMethodType.PASSWORD) && userLoginSettings?.allowLocalAuthentication}`,
        );

        return { redirect: "/passkey?" + passkey.params };
      }

      if (methods.authMethodTypes.includes(AuthenticationMethodType.IDP)) {
        const resp = await redirectUserToIDP(userId, organization);
        if (resp) {
          return resp;
        }
        // no single identity provider could be resolved, continue with the remaining methods
      }

      if (
        methods.authMethodTypes.includes(AuthenticationMethodType.PASSWORD) &&
        userLoginSettings?.allowLocalAuthentication
      ) {
        // user has no passkey setup and login settings allow passwords
        return toPasswordStep();
      }

      if (methods.authMethodTypes.includes(AuthenticationMethodType.IDP)) {
        return redirectToIDPSelection(organization);
      }

      if (methods.authMethodTypes.includes(AuthenticationMethodType.PASSWORD)) {
        // password authentication is not allowed
        return answerAsUnknownUser("errors.localAuthenticationNotAllowed");
      }
    }
  }

  logger.debug("User not found (0 potential users), checking registration options");

  // user not found, perform organization discovery if no org context provided
  let discoveredOrganization = command.organization;
  let effectiveLoginSettings = loginSettingsByContext;

  if (!command.organization && command.defaultOrganization) {
    const defaultLoginSettings = await getLoginSettings({ serviceConfig, organization: command.defaultOrganization });
    if (defaultLoginSettings) {
      effectiveLoginSettings = defaultLoginSettings;
    }
  }

  if (!discoveredOrganization) {
    const discovered = await discoverOrganization();

    if (discovered) {
      logger.debug("Org discovery successful", { organization: discovered.organization });
      discoveredOrganization = discovered.organization;
      // Use the discovered organization's login settings for subsequent checks
      effectiveLoginSettings = discovered.loginSettings;
    }
  }

  // When a user is not found, try to redirect to an external IdP if:
  // - local authentication is disabled, OR
  // - domain discovery resolved an organization (regardless of allowRegister)
  // Registration policy (allowRegister) controls local account creation only
  // and must not prevent authentication via an external IdP.
  // Fixes: https://github.com/zitadel/zitadel/issues/12021
  // Fixes: https://github.com/zitadel/zitadel/issues/12023
  //
  // Enumeration protection (ignoreUnknownUsernames) must NOT gate the redirect
  // when local authentication is disabled: in an IdP-only org, known users are
  // auto-redirected to the IdP, so sending unknown usernames to the very same
  // IdP is what keeps them indistinguishable. Diverting unknown users to the
  // decoy password screen instead would both break silent SSO for first-time
  // users (the IdP is meant to create the account on first login) and act as an
  // enumeration oracle (redirect = user exists, password screen = unknown).
  // Conversely, when local authentication is enabled, the decoy password screen
  // is what known (password) users see, so enumeration protection keeps gating
  // the discovery-based redirect there.

  if (!effectiveLoginSettings?.allowLocalAuthentication || (discoveredOrganization && !ignoreUnknownUsernames)) {
    const resp = await redirectUserToIDP(undefined, discoveredOrganization);
    if (resp) {
      logger.debug("Redirecting to IDP", { organization: discoveredOrganization });
      return resp;
    }

    // If local auth is disabled, there is no fallback — return error
    if (!effectiveLoginSettings?.allowLocalAuthentication) {
      logger.debug("IDP redirect failed and local auth not allowed, returning user not found");
      return answerAsUnknownUser();
    }
  }

  if (effectiveLoginSettings?.allowRegister && effectiveLoginSettings?.allowLocalAuthentication) {
    logger.debug("register and password both allowed");
    // the setting of the request, like every other branch: with the one of the discovered
    // organization an unknown user could be sent to /register where a known one gets /password
    if (discoveredOrganization && !ignoreUnknownUsernames) {
      logger.debug("Redirecting to registration page", { organization: discoveredOrganization });
      const params = new URLSearchParams({ organization: discoveredOrganization });

      if (command.requestId) {
        params.set("requestId", command.requestId);
      }

      if (command.loginName) {
        params.set("email", command.loginName);
      }

      return { redirect: "/register?" + params };
    } else {
      logger.debug("Not redirecting to register", {
        hasDiscoveredOrg: !!discoveredOrganization,
        ignoreUnknownUsernames,
      });
    }
  }

  return answerAsUnknownUser();
}

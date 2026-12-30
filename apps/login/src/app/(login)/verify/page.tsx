import { Alert } from "@/components/alert";
import { DynamicTheme } from "@/components/dynamic-theme";
import { Translated } from "@/components/translated";
import { UserAvatar } from "@/components/user-avatar";
import { VerifyForm } from "@/components/verify-form";
import { resolveMailLinkRequestId } from "@/lib/server/mail-request-proof";
import { getServiceConfig } from "@/lib/server/service-url";
import { loadMostRecentSession } from "@/lib/server/session";
import { getBrandingSettings, getLoginSettings, getUserByID, searchUsers } from "@/lib/server/zitadel";
import { LoginSettings } from "@zitadel/proto/zitadel/settings/v2/login_settings_pb";
import { HumanUser, User } from "@zitadel/proto/zitadel/user/v2/user_pb";
import { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { headers } from "next/headers";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("verify");
  return { title: t("verify.title") };
}

export default async function Page(props: { searchParams: Promise<any> }) {
  const rawSearchParams = await props.searchParams;

  // the request of a mail link is only kept in the browser that asked for that mail
  const requestId = await resolveMailLinkRequestId({
    code: rawSearchParams.code,
    requestId: rawSearchParams.requestId,
    mailId: rawSearchParams.mailId,
  });
  const searchParams: typeof rawSearchParams = { ...rawSearchParams, requestId };

  const { userId, loginName, code, organization, invite } = searchParams;

  const _headers = await headers();
  const { serviceConfig } = getServiceConfig(_headers);

  const branding = await getBrandingSettings({ serviceConfig, organization });

  let sessionFactors;
  let user: User | undefined;
  let human: HumanUser | undefined;
  let id: string | undefined;
  let loginSettings: LoginSettings | undefined;

  const autoSubmitCode = process.env.NEXT_PUBLIC_AUTO_SUBMIT_CODE === "true";

  if ("loginName" in searchParams) {
    sessionFactors = await loadMostRecentSession({
      serviceConfig,
      sessionParams: {
        loginName,
        organization,
      },
    });
  } else if ("userId" in searchParams && userId) {
    const userResponse = await getUserByID({ serviceConfig, userId });
    if (userResponse) {
      user = userResponse.user;
      if (user?.type.case === "human") {
        human = user.type.value as HumanUser;
      }
    }
  }

  id = userId ?? sessionFactors?.factors?.user?.id;

  if (!id && loginName) {
    if (!loginSettings) {
      loginSettings = await getLoginSettings({ serviceConfig, organization });
    }

    if (!loginSettings) {
      console.error("loginSettings not found");
      return;
    }

    // While enumeration protection applies, a user is never looked up by loginName here: the
    // page would hand the user ID to the browser. No flow depends on it, verification then
    // always comes with a session or with the userId from the mail.
    if (!loginSettings.ignoreUnknownUsernames) {
      const users = await searchUsers({
        serviceConfig,
        searchValue: loginName,
        loginSettings: loginSettings,
        organizationId: organization,
      });

      if (users.result && users.result.length === 1) {
        const foundUser = users.result[0];
        id = foundUser.userId;
        user = foundUser;
        if (user.type.case === "human") {
          human = user.type.value as HumanUser;
        }
      }
    }
  }

  const params = new URLSearchParams({
    userId: userId,
    initial: "true", // defines that a code is not required and is therefore not shown in the UI
  });

  if (loginName) {
    params.set("loginName", loginName);
  }

  if (organization) {
    params.set("organization", organization);
  }

  if (requestId) {
    params.set("requestId", requestId);
  }

  return (
    <DynamicTheme branding={branding}>
      <div className="flex flex-col space-y-4">
        <h1>
          <Translated i18nKey="verify.title" namespace="verify" />
        </h1>
        <p className="ztdl-p">
          <Translated i18nKey="verify.description" namespace="verify" />
        </p>

        {sessionFactors ? (
          <UserAvatar
            loginName={loginName ?? sessionFactors.factors?.user?.loginName}
            organizationId={sessionFactors.factors?.user?.organizationId}
            hideLoginNameSuffix={branding?.hideLoginNameSuffix}
            displayName={sessionFactors.factors?.user?.displayName}
            showDropdown
            searchParams={searchParams}
          ></UserAvatar>
        ) : (
          (user || loginName) && (
            <UserAvatar
              loginName={loginName ?? user?.preferredLoginName}
              // With enumeration protection the shown name must not depend on whether the user
              // was found, so it is formatted with the requested organization, not the user's.
              organizationId={
                loginSettings?.ignoreUnknownUsernames ? organization : (user?.details?.resourceOwner ?? organization)
              }
              hideLoginNameSuffix={branding?.hideLoginNameSuffix}
              displayName={human?.profile?.displayName}
              showDropdown={false}
            />
          )
        )}
      </div>

      <div className="w-full">
        {!id && (
          <div className="py-4">
            <Alert>
              <Translated i18nKey="unknownContext" namespace="error" />
            </Alert>
          </div>
        )}

        {id && (
          <VerifyForm
            loginName={loginName}
            organization={organization}
            userId={id}
            code={code}
            isInvite={invite === "true"}
            requestId={requestId}
            submit={autoSubmitCode}
          />
        )}
      </div>
    </DynamicTheme>
  );
}

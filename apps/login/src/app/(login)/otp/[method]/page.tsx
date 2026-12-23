import { Alert } from "@/components/alert";
import { DynamicTheme } from "@/components/dynamic-theme";
import { LoginOTP } from "@/components/login-otp";
import { RestartSignIn } from "@/components/restart-sign-in";
import { Translated } from "@/components/translated";
import { UserAvatar } from "@/components/user-avatar";
import { resolveMailLinkRequestId } from "@/lib/server/mail-request-proof";
import { getServiceConfig } from "@/lib/server/service-url";
import {
  loadMostRecentSession,
  resolveMostRecentSession,
  resolveSessionById,
  SESSION_RESOLUTION_MESSAGE_KEYS,
} from "@/lib/server/session";
import { getBrandingSettings, getLoginSettings } from "@/lib/server/zitadel";
import { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { headers } from "next/headers";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("otp");
  return { title: t("verify.title") };
}

export default async function Page(props: {
  searchParams: Promise<Record<string | number | symbol, string | undefined>>;
  params: Promise<Record<string | number | symbol, string | undefined>>;
}) {
  const params = await props.params;
  const rawSearchParams = await props.searchParams;

  // the request of a mail link is only kept in the browser that asked for that mail
  const requestId = await resolveMailLinkRequestId({
    code: rawSearchParams.code,
    requestId: rawSearchParams.requestId,
    mailId: rawSearchParams.mailId,
  });
  const searchParams: typeof rawSearchParams = { ...rawSearchParams, requestId };

  const _headers = await headers();
  const { serviceConfig } = getServiceConfig(_headers);

  const {
    loginName, // send from password page
    sessionId,
    organization,
    code,
  } = searchParams;

  const { method } = params;

  // Without a session id or login name no particular session is expected (bookmarks, bots): the most
  // recent one is used when there is one, and a miss is not a failure worth a reason or a log line.
  const { session, reason } = sessionId
    ? await resolveSessionById(serviceConfig, sessionId, organization, "otp_page")
    : loginName
      ? await resolveMostRecentSession({ serviceConfig, sessionParams: { loginName, organization } }, "otp_page")
      : { session: await loadMostRecentSession({ serviceConfig, sessionParams: { organization } }), reason: undefined };

  // email links do not come with organization, thus we need to use the session's organization
  const branding = await getBrandingSettings({
    serviceConfig,
    organization: organization ?? session?.factors?.user?.organizationId,
  });

  const loginSettings = await getLoginSettings({
    serviceConfig,
    organization: organization ?? session?.factors?.user?.organizationId,
  });

  return (
    <DynamicTheme branding={branding}>
      <div className="flex flex-col space-y-4">
        <h1>
          <Translated i18nKey="verify.title" namespace="otp" />
        </h1>
        {method === "time-based" && (
          <p className="ztdl-p">
            <Translated i18nKey="verify.totpDescription" namespace="otp" />
          </p>
        )}
        {method === "sms" && (
          <p className="ztdl-p">
            <Translated i18nKey="verify.smsDescription" namespace="otp" />
          </p>
        )}
        {method === "email" && (
          <p className="ztdl-p">
            <Translated i18nKey="verify.emailDescription" namespace="otp" />
          </p>
        )}

        {!session && (
          <div className="py-4">
            <Alert>
              {/* context was provided but the session could not be resolved, the reason picks the message */}
              <Translated i18nKey={reason ? SESSION_RESOLUTION_MESSAGE_KEYS[reason] : "unknownContext"} namespace="error" />
            </Alert>
            <RestartSignIn loginName={loginName} organization={organization} requestId={requestId} />
          </div>
        )}

        {session && (
          <UserAvatar
            loginName={loginName ?? session.factors?.user?.loginName}
            organizationId={session.factors?.user?.organizationId}
            hideLoginNameSuffix={branding?.hideLoginNameSuffix}
            displayName={session.factors?.user?.displayName}
            showDropdown
            searchParams={searchParams}
          ></UserAvatar>
        )}
      </div>

      <div className="w-full">
        {method && session && (
          <LoginOTP
            loginName={loginName ?? session.factors?.user?.loginName}
            sessionId={sessionId}
            requestId={requestId}
            organization={organization ?? session?.factors?.user?.organizationId}
            method={method}
            loginSettings={loginSettings}
            code={code}
          ></LoginOTP>
        )}
      </div>
    </DynamicTheme>
  );
}

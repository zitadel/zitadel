import { Alert, AlertType } from "@/components/alert";
import { AppSuccessLink } from "@/components/app-success-link";
import { Button, ButtonVariants } from "@/components/button";
import { DynamicTheme } from "@/components/dynamic-theme";
import { Translated } from "@/components/translated";
import { UserAvatar } from "@/components/user-avatar";
import { isSafeRedirectUri } from "@/lib/client-utils";
import { getAppRedirectUrl } from "@/lib/server/app-success-page";
import { resolveRedirectUri } from "@/lib/server/next-url";
import { passwordChangeRedirect } from "@/lib/server/password-change";
import { getServiceConfig } from "@/lib/server/service-url";
import { getSessionValidity, loadMostRecentSession, loadSessionById } from "@/lib/server/session";
import { getBrandingSettings, getLoginSettings } from "@/lib/server/zitadel";
import { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { headers } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("signedin");
  return { title: t("title", { user: "" }) };
}

export default async function Page(props: { searchParams: Promise<any> }) {
  const searchParams = await props.searchParams;

  const _headers = await headers();
  const { serviceConfig } = getServiceConfig(_headers);

  const { loginName, requestId, organization, sessionId } = searchParams;

  const branding = await getBrandingSettings({ serviceConfig, organization });

  const sessionFactors = sessionId
    ? await loadSessionById(serviceConfig, sessionId, organization)
    : await loadMostRecentSession({ serviceConfig, sessionParams: { loginName, organization } });

  // Native apps get this page with the callback URL of the completed request, like the Go login's
  // success page. The URL comes from a signed, httpOnly cookie bound to this request and session.
  const appRedirectUrl =
    typeof requestId === "string" && requestId.startsWith("oidc_") && typeof sessionId === "string" && sessionId
      ? await getAppRedirectUrl({ requestId, sessionId })
      : undefined;
  const showAppSuccess = !!appRedirectUrl && isSafeRedirectUri(appRedirectUrl);

  // A login without a request ends here, so a required password change is asked for here: right away
  // after a recent second factor, otherwise after signing in again. Logins with a request are checked
  // when they complete (OIDC, SAML, device).
  if (!requestId && sessionFactors?.factors?.user && sessionFactors.factors.password?.verifiedAt) {
    const validity = await getSessionValidity({ serviceConfig, session: sessionFactors });
    if (!validity.valid && validity.passwordChange !== undefined) {
      if (validity.passwordChange) {
        redirect(passwordChangeRedirect(sessionFactors, organization).redirect);
      }
      const passwordParams = new URLSearchParams({ loginName: sessionFactors.factors.user.loginName });
      if (sessionFactors.factors.user.organizationId) {
        passwordParams.append("organization", sessionFactors.factors.user.organizationId);
      }
      redirect(`/password?` + passwordParams);
    }
  }

  let loginSettings;
  if (!requestId) {
    loginSettings = await getLoginSettings({ serviceConfig, organization });
  }

  const redirectUri = showAppSuccess
    ? undefined
    : await resolveRedirectUri(
        requestId && sessionId
          ? { sessionId, requestId }
          : { loginName: loginName ?? sessionFactors?.factors?.user?.loginName },
        loginSettings?.defaultRedirectUri,
      );

  const isSamePage = redirectUri?.startsWith("/signedin") ?? false;

  return (
    <DynamicTheme branding={branding}>
      <div className="flex flex-col space-y-4">
        <h1>
          <Translated i18nKey="title" namespace="signedin" data={{ user: sessionFactors?.factors?.user?.displayName }} />
        </h1>
        <p className="ztdl-p mb-6 block">
          <Translated i18nKey={showAppSuccess ? "appDescription" : "description"} namespace="signedin" />
        </p>

        <UserAvatar
          loginName={loginName ?? sessionFactors?.factors?.user?.loginName}
          organizationId={sessionFactors?.factors?.user?.organizationId}
          hideLoginNameSuffix={branding?.hideLoginNameSuffix}
          displayName={sessionFactors?.factors?.user?.displayName ?? loginName}
          showDropdown={!(requestId && requestId.startsWith("device_"))}
          searchParams={searchParams}
        />
      </div>

      <div className="w-full">
        {requestId && requestId.startsWith("device_") && (
          <Alert type={AlertType.INFO}>
            You can now close this window and return to the device where you started the authorization process to continue.
          </Alert>
        )}

        {showAppSuccess && appRedirectUrl && <AppSuccessLink url={appRedirectUrl} />}

        {redirectUri && !isSamePage && (
          <div className="mt-8 flex w-full flex-row items-center">
            <span className="flex-grow"></span>

            <Link href={redirectUri}>
              <Button type="submit" className="self-end" variant={ButtonVariants.Primary}>
                <Translated i18nKey="continue" namespace="signedin" />
              </Button>
            </Link>
          </div>
        )}
      </div>
    </DynamicTheme>
  );
}

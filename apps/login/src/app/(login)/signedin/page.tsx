import { Alert, AlertType } from "@/components/alert";
import { AppSuccessForm } from "@/components/app-success-form";
import { Button, ButtonVariants } from "@/components/button";
import { DynamicTheme } from "@/components/dynamic-theme";
import { Translated } from "@/components/translated";
import { UserAvatar } from "@/components/user-avatar";
import { needsAppSuccessPage } from "@/lib/server/app-success-page";
import { resolveRedirectUri } from "@/lib/server/next-url";
import { getServiceConfig } from "@/lib/server/service-url";
import { loadMostRecentSession, loadSessionById } from "@/lib/server/session";
import { getBrandingSettings, getLoginSettings } from "@/lib/server/zitadel";
import { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { headers } from "next/headers";
import Link from "next/link";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("signedin");
  return { title: t("title", { user: "" }) };
}

export default async function Page(props: { searchParams: Promise<any> }) {
  const searchParams = await props.searchParams;

  const _headers = await headers();
  const { serviceConfig } = getServiceConfig(_headers);

  const { loginName, requestId, organization, sessionId, error } = searchParams;

  const branding = await getBrandingSettings({ serviceConfig, organization });

  const sessionFactors = sessionId
    ? await loadSessionById(serviceConfig, sessionId, organization)
    : await loadMostRecentSession({ serviceConfig, sessionParams: { loginName, organization } });

  // Native apps get this page before the redirect to the app, like the Go login's success page.
  // Decided on the server from the application's configuration, never from the URL alone.
  const showAppSuccess =
    typeof requestId === "string" &&
    requestId.startsWith("oidc_") &&
    typeof sessionId === "string" &&
    !!sessionId &&
    (await needsAppSuccessPage({ serviceConfig, requestId }));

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

        {showAppSuccess && error && (
          <Alert>
            <Translated i18nKey="error.description" namespace="signedin" />
          </Alert>
        )}

        {showAppSuccess && (
          <AppSuccessForm
            requestId={requestId}
            sessionId={sessionId}
            organization={typeof organization === "string" && organization ? organization : undefined}
            autoSubmit={!error}
          />
        )}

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

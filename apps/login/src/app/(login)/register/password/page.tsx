import { DynamicTheme } from "@/components/dynamic-theme";
import { SetRegisterPasswordForm } from "@/components/set-register-password-form";
import { Translated } from "@/components/translated";
import { getRegistrationState } from "@/lib/server/registration-state";
import { getServiceConfig } from "@/lib/server/service-url";
import {
  getBrandingSettings,
  getDefaultOrg,
  getLegalAndSupportSettings,
  getLoginSettings,
  getPasswordComplexitySettings,
} from "@/lib/server/zitadel";
import { Organization } from "@zitadel/proto/zitadel/org/v2/org_pb";
import { headers } from "next/headers";

export default async function Page() {
  const registrationState = await getRegistrationState();

  let organization = registrationState?.organization;
  const email = registrationState?.email;

  const _headers = await headers();
  const { serviceConfig } = getServiceConfig(_headers);

  if (!organization) {
    const org: Organization | null = await getDefaultOrg({ serviceConfig });
    if (org) {
      organization = org.id;
    }
  }

  const missingData =
    !registrationState?.email ||
    !registrationState.firstName ||
    !registrationState.lastName ||
    !registrationState.organization;

  const legal = await getLegalAndSupportSettings({ serviceConfig, organization });
  const passwordComplexitySettings = await getPasswordComplexitySettings({ serviceConfig, organization });

  const branding = await getBrandingSettings({ serviceConfig, organization });

  const loginSettings = await getLoginSettings({ serviceConfig, organization });

  return missingData ? (
    <DynamicTheme branding={branding}>
      <div className="flex flex-col items-center space-y-4">
        <h1>
          <Translated i18nKey="missingdata.title" namespace="register" />
        </h1>
        <p className="ztdl-p">
          <Translated i18nKey="missingdata.description" namespace="register" />
        </p>
      </div>
      <div className="w-full"></div>
    </DynamicTheme>
  ) : loginSettings?.allowRegister && loginSettings.allowLocalAuthentication ? (
    <DynamicTheme branding={branding}>
      <div className="flex flex-col space-y-4">
        <h1>
          <Translated i18nKey="password.title" namespace="register" />
        </h1>
        <p className="ztdl-p">
          <Translated i18nKey="description" namespace="register" />
        </p>
      </div>

      <div className="w-full">
        {legal && passwordComplexitySettings && (
          <SetRegisterPasswordForm
            passwordComplexitySettings={passwordComplexitySettings}
            email={email ?? ""}
          />
        )}
      </div>
    </DynamicTheme>
  ) : (
    <DynamicTheme branding={branding}>
      <div className="flex flex-col space-y-4">
        <h1>
          <Translated i18nKey="disabled.title" namespace="register" />
        </h1>
        <p className="ztdl-p">
          <Translated i18nKey="disabled.description" namespace="register" />
        </p>
      </div>
      <div className="w-full"></div>
    </DynamicTheme>
  );
}

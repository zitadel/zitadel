import "server-only";

import { loginClientKeyToken, systemAPIToken } from "@/lib/server/api";
import { hasLoginClientKey, hasServiceUserToken, hasSystemUserCredentials } from "@/lib/server/deployment";
import { createServerTransport, ServiceConfig } from "@/lib/server/zitadel";
import { createClientFor } from "@zitadel/client";
import { ApplicationService } from "@zitadel/proto/zitadel/application/v2/application_service_pb";
import { IdentityProviderService } from "@zitadel/proto/zitadel/idp/v2/idp_service_pb";
import { InternalPermissionService } from "@zitadel/proto/zitadel/internal_permission/v2/internal_permission_service_pb";
import { OIDCService } from "@zitadel/proto/zitadel/oidc/v2/oidc_service_pb";
import { OrganizationService } from "@zitadel/proto/zitadel/org/v2/org_service_pb";
import { SAMLService } from "@zitadel/proto/zitadel/saml/v2/saml_service_pb";
import { SessionService } from "@zitadel/proto/zitadel/session/v2/session_service_pb";
import { SettingsService } from "@zitadel/proto/zitadel/settings/v2/settings_service_pb";
import { UserService } from "@zitadel/proto/zitadel/user/v2/user_service_pb";

type ServiceClass =
  | typeof IdentityProviderService
  | typeof UserService
  | typeof OrganizationService
  | typeof SessionService
  | typeof OIDCService
  | typeof SettingsService
  | typeof SAMLService
  | typeof InternalPermissionService
  | typeof ApplicationService;

export async function createServiceForHost<T extends ServiceClass>(service: T, serviceConfig: ServiceConfig) {
  let token;

  // Determine authentication method based on available credentials
  // Priority: system user JWT > login client key > service account token
  if (hasSystemUserCredentials()) {
    token = await systemAPIToken();
  } else if (hasLoginClientKey()) {
    token = await loginClientKeyToken();
  } else if (hasServiceUserToken()) {
    // Use service account token authentication (self-hosted)
    token = process.env.ZITADEL_SERVICE_USER_TOKEN;
  } else {
    throw new Error(
      "No authentication credentials found. Set ZITADEL_LOGINCLIENT_KEYFILE, or system user credentials (AUDIENCE, SYSTEM_USER_ID, SYSTEM_USER_PRIVATE_KEY or SYSTEM_USER_PRIVATE_KEY_FILE), or ZITADEL_SERVICE_USER_TOKEN",
    );
  }

  if (!serviceConfig) {
    throw new Error("No service config found");
  }

  const transport = createServerTransport(token, serviceConfig);

  return createClientFor<T>(service)(transport);
}

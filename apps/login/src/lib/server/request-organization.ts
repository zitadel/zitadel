import "server-only";

import { createLogger } from "@/lib/server/logger";
import { getAuthRequest, getOrgsByDomain, ServiceConfig } from "@/lib/server/zitadel";

const logger = createLogger("request-organization");

const ORG_SCOPE_REGEX = /urn:zitadel:iam:org:id:([0-9]+)/;
const ORG_DOMAIN_SCOPE_REGEX = /urn:zitadel:iam:org:domain:primary:(.+)/;

export type RequestOrganization = {
  organization: string;
  orgDomain: string;
};

/**
 * The organization an OIDC auth request asks for through its scopes:
 * `urn:zitadel:iam:org:id:{id}`, or else `urn:zitadel:iam:org:domain:primary:{domain}`
 * when exactly one organization owns that domain. Empty strings when it asks for none.
 */
export async function getOrganizationFromScope({
  serviceConfig,
  scope,
}: {
  serviceConfig: ServiceConfig;
  scope: string[];
}): Promise<RequestOrganization> {
  const orgScope = scope.find((s) => ORG_SCOPE_REGEX.test(s));
  if (orgScope) {
    return { organization: ORG_SCOPE_REGEX.exec(orgScope)?.[1] ?? "", orgDomain: "" };
  }

  const orgDomainScope = scope.find((s) => ORG_DOMAIN_SCOPE_REGEX.test(s));
  const scopeDomain = orgDomainScope ? (ORG_DOMAIN_SCOPE_REGEX.exec(orgDomainScope)?.[1] ?? "") : "";
  if (!scopeDomain) {
    return { organization: "", orgDomain: "" };
  }

  logger.info("Extracted org domain:", { orgDomain: scopeDomain });
  const orgs = await getOrgsByDomain({ serviceConfig, domain: scopeDomain });
  if (orgs.result && orgs.result.length === 1) {
    return { organization: orgs.result[0].id ?? "", orgDomain: scopeDomain };
  }

  return { organization: "", orgDomain: "" };
}

/**
 * The organization the login request itself is scoped to, independent of any
 * `organization` search parameter. Later steps put the organization of the user
 * that was found on the URL, which says nothing about the next account.
 *
 * Only OIDC requests can carry an organization scope; SAML and device
 * authorization requests resolve to no organization.
 */
export async function getRequestOrganization({
  serviceConfig,
  requestId,
}: {
  serviceConfig: ServiceConfig;
  requestId: string;
}): Promise<RequestOrganization> {
  if (!requestId.startsWith("oidc_")) {
    return { organization: "", orgDomain: "" };
  }

  const { authRequest } = await getAuthRequest({ serviceConfig, authRequestId: requestId.replace("oidc_", "") });

  return getOrganizationFromScope({ serviceConfig, scope: authRequest?.scope ?? [] });
}

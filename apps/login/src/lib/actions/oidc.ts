"use server";

import { getAllSessions } from "@/lib/server/cookies";
import { setDeviceCodeCheckCookie } from "@/lib/server/device-code-check";
import { createLogger } from "@/lib/server/logger";
import { getNextUrl } from "@/lib/server/next-url";
import { getServiceConfig } from "@/lib/server/service-url";
import { isSessionValid } from "@/lib/server/session";
import {
  listSessions,
  ServiceConfig,
  getDeviceAuthorizationRequest as zitadelGetDeviceAuthorizationRequest,
} from "@/lib/server/zitadel";
import { Session } from "@zitadel/proto/zitadel/session/v2/session_pb";
import { headers } from "next/headers";

const logger = createLogger("device-code");

// Where the user authenticates before the consent page. Like flow-initiation.ts for OIDC/SAML, a
// browser with a live session is not sent to /loginname. Its only account is used directly if the
// session is valid; the account picker is shown if there is a choice to make or the session has to
// be completed first. The consent page follows in every case, so nothing is approved here.
async function getAuthenticationUrl(serviceConfig: ServiceConfig, requestId: string): Promise<string> {
  const params = new URLSearchParams({ requestId });
  const ids = (await getAllSessions()).map((s) => s.id).filter((id) => !!id);

  if (!ids.length) {
    return `/loginname?${params}`;
  }

  let sessions: Session[];
  try {
    const response = await listSessions({ serviceConfig, ids });
    sessions = response?.sessions ?? [];
  } catch (error) {
    logger.warn("Failed to load sessions for device flow, falling back to loginname", { error });
    return `/loginname?${params}`;
  }

  if (!sessions.length) {
    return `/loginname?${params}`;
  }

  // Counts the cookie entries, not the live sessions: the picker also lists accounts whose session ended.
  if (ids.length === 1) {
    const [session] = sessions;
    try {
      if (await isSessionValid({ serviceConfig, session })) {
        return await getNextUrl({
          sessionId: session.id,
          requestId,
          organization: session.factors?.user?.organizationId,
        });
      }
    } catch (error) {
      logger.warn("Failed to validate the session for device flow, falling back to accounts", { error });
    }
  }

  return `/accounts?${params}`;
}

export async function getDeviceAuthorizationRequest(userCode: string) {
  const _headers = await headers();
  const { serviceConfig } = getServiceConfig(_headers);

  const { deviceAuthorizationRequest } = await zitadelGetDeviceAuthorizationRequest({ serviceConfig, userCode });

  if (!deviceAuthorizationRequest) {
    return { deviceAuthorizationRequest: undefined, nextUrl: undefined };
  }

  await setDeviceCodeCheckCookie(userCode);

  // authenticate first, consent is asked for afterwards on /device/consent
  const nextUrl = await getAuthenticationUrl(serviceConfig, `device_${userCode}`);

  return { deviceAuthorizationRequest, nextUrl };
}

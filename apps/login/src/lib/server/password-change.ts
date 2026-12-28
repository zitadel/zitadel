import "server-only";

import { getPasswordExpirySettings, getUserByID, ServiceConfig } from "@/lib/server/zitadel";
import { timestampDate } from "@zitadel/client";
import { Session } from "@zitadel/proto/zitadel/session/v2/session_pb";
import { PasswordExpirySettings } from "@zitadel/proto/zitadel/settings/v2/password_settings_pb";
import { HumanUser, User } from "@zitadel/proto/zitadel/user/v2/user_pb";
import moment from "moment";

/**
 * Reports whether the user must change their password: it is marked as change-required, or it is older
 * than the maximum age of the password expiry settings.
 */
export function isPasswordChangeRequired(
  expirySettings: PasswordExpirySettings | undefined,
  humanUser: HumanUser | undefined,
): boolean {
  if (humanUser?.passwordChangeRequired) {
    return true;
  }
  if (expirySettings?.maxAgeDays && humanUser?.passwordChanged) {
    const maxAgeDays = Number(expirySettings.maxAgeDays); // Convert bigint to number
    const outdatedPassword = moment(timestampDate(humanUser.passwordChanged)).add(maxAgeDays, "days");
    return moment().isAfter(outdatedPassword);
  }
  return false;
}

/**
 * Loads what decides whether the user must change their password: the user, unless the caller already
 * loaded it in the same request, and the password expiry settings of the organization. It returns the
 * user, so later checks of the same request do not load it again. Do not pass a user loaded before the
 * password was set: it still carries the old change-required flag.
 */
export async function loadPasswordChangeState({
  serviceConfig,
  userId,
  orgId,
  user,
}: {
  serviceConfig: ServiceConfig;
  userId: string;
  orgId?: string;
  user?: User;
}): Promise<{ required: boolean; user?: User }> {
  const loadedUser = user?.userId === userId ? user : undefined;
  const [userResponse, expirySettings] = await Promise.all([
    loadedUser ? { user: loadedUser } : getUserByID({ serviceConfig, userId }),
    getPasswordExpirySettings({ serviceConfig, orgId }),
  ]);
  const humanUser = userResponse?.user?.type.case === "human" ? userResponse.user.type.value : undefined;
  return { required: isPasswordChangeRequired(expirySettings, humanUser), user: userResponse?.user };
}

/**
 * Builds the redirect to the password change page, keeping the login's context.
 */
export function passwordChangeRedirect(session: Session, organization?: string, requestId?: string) {
  const params = new URLSearchParams({
    loginName: session.factors?.user?.loginName as string,
  });

  if (organization || session.factors?.user?.organizationId) {
    params.append("organization", session.factors?.user?.organizationId as string);
  }

  if (requestId) {
    params.append("requestId", requestId);
  }

  return { redirect: "/password/change?" + params };
}

import "server-only";

import { getLoginSettings, ServiceConfig } from "@/lib/server/zitadel";

type LoginSettingsLoader = (organization?: string) => ReturnType<typeof getLoginSettings>;

/**
 * Loads the login settings of an organization (the instance settings without one) at most once.
 *
 * An action reads the settings of the request, of the default organization and of the found user.
 * These are often the same organization, and not every deployment has the API cache enabled.
 */
export function loginSettingsLoader(serviceConfig: ServiceConfig): LoginSettingsLoader {
  const loaded = new Map<string, ReturnType<typeof getLoginSettings>>();

  return (organization) => {
    const key = organization || "";
    let loginSettings = loaded.get(key);

    if (!loginSettings) {
      loginSettings = getLoginSettings({ serviceConfig, organization });
      loaded.set(key, loginSettings);
    }

    return loginSettings;
  };
}

/**
 * Whether known and unknown users must stay indistinguishable ("Ignore unknown usernames").
 *
 * Every step of a flow has to come to the same answer, so it is always read from the login
 * settings of the organization the request is scoped to (the instance settings without one),
 * never from a default organization or from the user that was found.
 */
export async function isEnumerationProtected({
  serviceConfig,
  organization,
  loadLoginSettings = loginSettingsLoader(serviceConfig),
}: {
  serviceConfig: ServiceConfig;
  organization?: string;
  /** the loader of the action, so settings it already has are not read again */
  loadLoginSettings?: LoginSettingsLoader;
}): Promise<boolean> {
  const loginSettings = await loadLoginSettings(organization);

  return !!loginSettings?.ignoreUnknownUsernames;
}

/**
 * Resolves once `ms` have passed since `start`, so that code paths of different length take the
 * same time for the caller.
 */
export async function waitUntilElapsed(start: number, ms: number): Promise<void> {
  const remaining = start + ms - Date.now();

  if (remaining > 0) {
    await new Promise((resolve) => setTimeout(resolve, remaining));
  }
}

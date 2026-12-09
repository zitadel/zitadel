"use client";

import { APP_REDIRECT_EVENT, isAppRedirect, isSafeRedirectUri } from "@/lib/client-utils";
import { useEffect, useState } from "react";
import { ButtonColors, ButtonSizes, ButtonVariants, getButtonClasses } from "./button";
import { Translated } from "./translated";

/** How long the page waits for the app to open before it offers the link. */
export const APP_REDIRECT_FALLBACK_DELAY_MS = 1500;

/**
 * Offers a link to the app when a redirect to it did not leave the page.
 *
 * After a login step the browser is sent to the application's redirect URI. For a native app that is
 * a custom scheme, and browsers may refuse to open an app without a recent user tap. The step's tap is
 * seconds old by then, so the redirect can fail silently. A tap on this link opens the app.
 */
export function AppRedirectFallback() {
  const [url, setUrl] = useState<string>();

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;

    function onAppRedirect(event: Event) {
      const target = (event as CustomEvent<unknown>).detail;
      if (typeof target !== "string" || !isAppRedirect(target) || !isSafeRedirectUri(target)) {
        return;
      }

      clearTimeout(timer);
      timer = setTimeout(() => {
        // the page is hidden when the app opened
        if (document.visibilityState === "visible") {
          setUrl(target);
        }
      }, APP_REDIRECT_FALLBACK_DELAY_MS);
    }

    window.addEventListener(APP_REDIRECT_EVENT, onAppRedirect);
    return () => {
      window.removeEventListener(APP_REDIRECT_EVENT, onAppRedirect);
      clearTimeout(timer);
    };
  }, []);

  if (!url) {
    return null;
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="app-redirect-fallback-description"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 px-4"
    >
      <div className="bg-background-light-500 dark:bg-background-dark-500 flex w-full max-w-[400px] flex-col items-center space-y-4 rounded-md p-6 text-center">
        <p id="app-redirect-fallback-description">
          <Translated i18nKey="appRedirect.description" namespace="common" />
        </p>
        <a
          href={url} // lgtm[js/client-side-unvalidated-url-redirection] validated by isSafeRedirectUri above
          className={getButtonClasses(ButtonSizes.Small, ButtonVariants.Primary, ButtonColors.Primary)}
          data-testid="app-redirect-fallback-link"
        >
          <Translated i18nKey="appRedirect.button" namespace="common" />
        </a>
      </div>
    </div>
  );
}

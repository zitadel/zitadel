"use client";

import {
  ButtonColors,
  ButtonSizes,
  ButtonVariants,
  getButtonClasses,
  getDefaultButtonAppearance,
  getDefaultButtonRoundness,
} from "@/components/button";
import { Translated } from "@/components/translated";
import { useEffect, useRef } from "react";

type Props = {
  requestId: string;
  /** The callback URL of the completed request, already checked with isSafeRedirectUri. */
  url: string;
};

/**
 * The success page link for native apps. The page redirects to the app once on load, like the
 * Go login's success page. Browsers can block that redirect without a recent user gesture; a tap
 * on the link is one, so the link opens the app, and it can be tapped as often as needed.
 */
export function AppSuccessLink({ requestId, url }: Props) {
  const redirected = useRef(false);

  useEffect(() => {
    // the ref keeps React strict mode (effects run twice in development) from redirecting twice
    if (redirected.current) {
      return;
    }
    redirected.current = true;

    // Redirect only once per request, also across reloads: the code in the URL is single-use,
    // so after a reload the user decides with the link.
    const key = `zitadel.app-redirect:${requestId}`;
    try {
      if (window.sessionStorage.getItem(key)) {
        return;
      }
      window.sessionStorage.setItem(key, "1");
    } catch {
      // storage unavailable (e.g. blocked): redirect anyway
    }

    window.location.href = url; // lgtm[js/client-side-unvalidated-url-redirection] validated on the server
  }, [requestId, url]);

  return (
    <div className="mt-8 flex w-full flex-row items-center">
      <span className="flex-grow"></span>
      <a
        href={url}
        data-testid="app-success-continue"
        className={`${getButtonClasses(
          ButtonSizes.Small,
          ButtonVariants.Primary,
          ButtonColors.Primary,
          getDefaultButtonRoundness(),
          getDefaultButtonAppearance(),
        )} self-end`}
      >
        <Translated i18nKey="continue" namespace="signedin" />
      </a>
    </div>
  );
}

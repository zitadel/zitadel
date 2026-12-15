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
import { useEffect } from "react";

type Props = {
  /** The callback URL of the completed request, already checked with isSafeRedirectUri. */
  url: string;
};

/**
 * The success page link for native apps. The page redirects to the app when it loads, like the
 * Go login's success page. Browsers can block that redirect without a recent user gesture; a tap
 * on the link is one, so the link opens the app. It is a plain link and can be tapped as often as
 * needed; the code in it stays valid until the app exchanges it.
 */
export function AppSuccessLink({ url }: Props) {
  // Automatic redirect to the app when the page loads (like the Go login's login_success.js).
  // The URL does not change while the page is open, so this runs once; `url` is only listed as a
  // dependency for the hooks lint rule. React strict mode runs it twice in development, which only
  // navigates to the same URL again.
  useEffect(() => {
    window.location.href = url; // lgtm[js/client-side-unvalidated-url-redirection] validated on the server
  }, [url]);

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

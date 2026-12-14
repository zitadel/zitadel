"use client";

import { useEffect, useRef, useState } from "react";

/** What the steps of a running ceremony get. */
export type Ceremony = {
  /** Aborted when the ceremony is aborted; pass it to navigator.credentials.get/create. */
  signal: AbortSignal;
  /** False once the ceremony was aborted or released: drop its results, show none of its errors. */
  isCurrent: () => boolean;
};

/**
 * The steps of one ceremony, e.g. request a challenge, navigator.credentials.get, verify.
 * Resolves true when the page is navigating away: the ceremony then stays current and the
 * caller's Continue stays disabled, so no new ceremony replaces the one that succeeded.
 */
export type CeremonySteps = (ceremony: Ceremony) => Promise<boolean>;

/**
 * Runs WebAuthn ceremonies (passkey or security key sign-in or registration) one at a time.
 *
 * Why: on iOS/WebKit, taps reach the page while the native passkey sheet is open. A second
 * ceremony started that way replaces the challenge of the first one, or, for a registration
 * with an emailed code, spends a code the first one already used.
 *
 * - `start` runs the steps unless a ceremony is running. The current ceremony is held in a ref,
 *   not state: two taps can land before React commits `running`.
 * - `running` is true while a ceremony runs and while the page navigates away after it; use it
 *   to disable Continue. With `autoStart` the ceremony starts on mount, so it starts true.
 * - Unmounting (Back, any navigation) aborts the ceremony. Under strict mode the first run is
 *   aborted before it reaches the prompt, unless its steps share work between runs.
 * - When Safari restores the page from the back/forward cache, or after `releaseAfter`, a
 *   ceremony that navigated away is released and Continue becomes usable again.
 */
export function useWebAuthnCeremony(steps: CeremonySteps, { autoStart }: { autoStart: boolean }) {
  const [running, setRunning] = useState<boolean>(autoStart);
  const current = useRef<AbortController | null>(null);
  const releaseTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    if (autoStart) {
      start();
    }

    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) {
        release();
      }
    };
    window.addEventListener("pageshow", onPageShow);

    return () => {
      window.removeEventListener("pageshow", onPageShow);
      abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function start() {
    if (current.current) {
      return;
    }
    const controller = new AbortController();
    current.current = controller;
    clearTimeout(releaseTimer.current);
    setRunning(true);

    const isCurrent = () => current.current === controller;

    void (async () => {
      let navigating = false;
      try {
        navigating = await steps({ signal: controller.signal, isCurrent });
      } finally {
        if (isCurrent() && !navigating) {
          current.current = null;
          setRunning(false);
        }
      }
    })();
  }

  /** Aborts the running ceremony, e.g. right before leaving the page with another option. */
  function abort() {
    clearTimeout(releaseTimer.current);
    current.current?.abort();
    current.current = null;
  }

  function release() {
    clearTimeout(releaseTimer.current);
    current.current = null;
    setRunning(false);
  }

  /**
   * Releases a ceremony that navigated away after `ms`, for redirects that may leave the page
   * in place (e.g. a native app's custom-scheme callback).
   */
  function releaseAfter(ms: number) {
    clearTimeout(releaseTimer.current);
    releaseTimer.current = setTimeout(release, ms);
  }

  return { running, start, abort, releaseAfter };
}

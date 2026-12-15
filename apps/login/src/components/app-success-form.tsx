"use client";

import { Button, ButtonVariants } from "@/components/button";
import { Translated } from "@/components/translated";
import { useEffect, useRef } from "react";

type Props = {
  requestId: string;
  sessionId: string;
  organization?: string;
  /** Submit the form once when the page loads, like the Go login's success page. */
  autoSubmit: boolean;
};

/**
 * The success page form for native apps. Posting it completes the request and redirects to the
 * app (`app/(login)/signedin/continue/route.ts`). A tap on the button is a user gesture, so the
 * browser opens the app even when it blocked the automatic submit.
 */
export function AppSuccessForm({ requestId, sessionId, organization, autoSubmit }: Props) {
  const formRef = useRef<HTMLFormElement>(null);
  const submitted = useRef(false);

  useEffect(() => {
    // the ref keeps React strict mode (effects run twice in development) from posting twice
    if (!autoSubmit || submitted.current || !formRef.current) {
      return;
    }
    submitted.current = true;
    formRef.current.submit();
  }, [autoSubmit]);

  const basePath = process.env.NEXT_PUBLIC_BASE_PATH || "";

  return (
    <form
      ref={formRef}
      method="POST"
      action={`${basePath}/signedin/continue`}
      className="mt-8 flex w-full flex-row items-center"
    >
      <input type="hidden" name="requestId" value={requestId} />
      <input type="hidden" name="sessionId" value={sessionId} />
      {organization && <input type="hidden" name="organization" value={organization} />}
      <span className="flex-grow"></span>
      <Button type="submit" className="self-end" variant={ButtonVariants.Primary} data-testid="app-success-continue">
        <Translated i18nKey="continue" namespace="signedin" />
      </Button>
    </form>
  );
}

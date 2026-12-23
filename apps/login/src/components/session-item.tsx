"use client";

import { sendLoginname } from "@/lib/actions/loginname";
import { clearSession, continueWithSession, ContinueWithSessionCommand } from "@/lib/actions/session";
import { handleServerActionResponse } from "@/lib/client-utils";
import { useSettledAction } from "@/lib/settled-action";
import { XCircleIcon } from "@heroicons/react/24/outline";
import * as Tooltip from "@radix-ui/react-tooltip";
import { Timestamp, timestampDate } from "@zitadel/client";
import { Session } from "@zitadel/proto/zitadel/session/v2/session_pb";
import moment from "moment";
import { useLocale, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import React, { useRef, useState } from "react";
import { Alert } from "./alert";
import { Avatar } from "./avatar";
import { Translated } from "./translated";

export function isSessionPrimaryFactorAndLifetimeValid(session: Partial<Session>): {
  valid: boolean;
  verifiedAt?: Timestamp;
} {
  const validPassword = session?.factors?.password?.verifiedAt;
  const validPasskey = session?.factors?.webAuthN?.verifiedAt;
  const validIDP = session?.factors?.intent?.verifiedAt;

  const stillValid = session.expirationDate ? timestampDate(session.expirationDate) > new Date() : true;

  const verifiedAt = validPassword || validPasskey || validIDP;
  const valid = !!((validPassword || validPasskey || validIDP) && stillValid);

  return { valid, verifiedAt };
}

export function SessionItem({
  session,
  reload,
  requestId,
  shownLoginName,
}: {
  session: Session;
  reload: () => void;
  requestId?: string;
  // The login name to display; the session's own login name is still the one used to sign in.
  shownLoginName?: string;
}) {
  const currentLocale = useLocale();
  moment.locale(currentLocale === "zh" ? "zh-cn" : currentLocale);
  const t = useTranslations("error");

  const [_loading, setLoading] = useState<boolean>(false);

  /**
   * Returns true when the session was removed (server-side and from the cookie).
   * On failure the error is shown and the card must stay in the list.
   */
  async function clearSessionId(id: string): Promise<boolean> {
    setLoading(true);
    setError(null);
    try {
      // the X removes the account from this browser, a sign out alone would keep it in the list
      const response = await clearSession({ sessionId: id, keepAccount: false });
      if (response && "error" in response && response.error) {
        setError(response.error);
        return false;
      }
      return true;
    } catch {
      setError(t("couldNotClearSession"));
      return false;
    } finally {
      setLoading(false);
    }
  }

  const { valid, verifiedAt } = isSessionPrimaryFactorAndLifetimeValid(session);

  const [error, setError] = useState<string | null>(null);

  const router = useRouter();
  const runAction = useSettledAction();
  const continuing = useRef(false);

  return (
    <>
      <Tooltip.Root delayDuration={300}>
        <Tooltip.Trigger asChild>
          <button
            onClick={async () => {
              // one request per card at a time: a second click while the first one waits
              // would complete the same auth request twice
              if (continuing.current) {
                return;
              }
              continuing.current = true;
              setLoading(true);
              try {
                if (valid && session?.factors?.user) {
                  const command: ContinueWithSessionCommand = { sessionId: session.id, requestId };

                  const callbackResponse = await runAction(() => continueWithSession(command));

                  handleServerActionResponse(callbackResponse, router, (e) => setError(e));
                } else if (session.factors?.user) {
                  const command = {
                    loginName: session.factors?.user?.loginName,
                    organization: session.factors.user.organizationId,
                    requestId: requestId,
                  };
                  const res = await runAction(() => sendLoginname(command));

                  handleServerActionResponse(res, router, (e) => setError(e));
                }
              } catch {
                setError("An internal error occurred");
              } finally {
                continuing.current = false;
                setLoading(false);
              }
            }}
            className="group border-divider-light bg-background-light-400 dark:bg-background-dark-400 flex flex-row items-center rounded-md border px-4 py-2 transition-all hover:shadow-lg dark:hover:bg-white/10"
          >
            <div className="pr-4">
              <Avatar
                size="small"
                loginName={session.factors?.user?.loginName as string}
                name={session.factors?.user?.displayName ?? ""}
              />
            </div>

            <div className="flex flex-col items-start overflow-hidden">
              <span className="">{session.factors?.user?.displayName}</span>
              <span className="text-xs text-ellipsis opacity-80">{shownLoginName ?? session.factors?.user?.loginName}</span>
              {valid ? (
                <span className="text-xs text-ellipsis opacity-80">
                  <Translated i18nKey="verified" namespace="accounts" />{" "}
                  {verifiedAt && moment(timestampDate(verifiedAt)).fromNow()}
                </span>
              ) : (
                verifiedAt && (
                  <span className="text-xs text-ellipsis opacity-80">
                    <Translated i18nKey="expired" namespace="accounts" />{" "}
                    {session.expirationDate && moment(timestampDate(session.expirationDate)).fromNow()}
                  </span>
                )
              )}
            </div>

            <span className="flex-grow"></span>
            <div className="relative flex flex-row items-center">
              {valid ? (
                <div className="absolute right-6 mx-2 h-2 w-2 transform rounded-full bg-green-500 transition-all group-hover:right-6 sm:right-0"></div>
              ) : (
                <div className="absolute right-6 mx-2 h-2 w-2 transform rounded-full bg-red-500 transition-all group-hover:right-6 sm:right-0"></div>
              )}

              <XCircleIcon
                className="h-5 w-5 opacity-50 transition-all group-hover:block hover:opacity-100 sm:hidden"
                onClick={async (event: React.MouseEvent) => {
                  event.preventDefault();
                  event.stopPropagation();
                  if (await clearSessionId(session.id)) {
                    reload();
                  }
                }}
              />
            </div>
          </button>
        </Tooltip.Trigger>
        {valid && session.expirationDate && (
          <Tooltip.Portal>
            <Tooltip.Content
              className="bg-background-light-500 dark:bg-background-dark-500 z-50 rounded-md border px-3 py-2 text-xs text-black shadow-xl select-none dark:border-white/20 dark:text-white"
              sideOffset={5}
            >
              Expires {moment(timestampDate(session.expirationDate)).fromNow()}
              <Tooltip.Arrow className="fill-white dark:fill-white/20" />
            </Tooltip.Content>
          </Tooltip.Portal>
        )}
      </Tooltip.Root>
      {error && <Alert>{error}</Alert>}
    </>
  );
}

import * as Tooltip from "@radix-ui/react-tooltip";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Session } from "@zitadel/proto/zitadel/session/v2/session_pb";
import { AbstractIntlMessages, NextIntlClientProvider } from "next-intl";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import de from "../../locales/de.json";
import tr from "../../locales/tr.json";
import { SessionClearItem } from "./session-clear-item";
import { SessionItem } from "./session-item";

vi.mock("@zitadel/client", () => ({
  timestampDate: (timestamp: { seconds: bigint }) => new Date(Number(timestamp.seconds) * 1000),
}));
vi.mock("@/lib/actions/loginname", () => ({ sendLoginname: vi.fn() }));
vi.mock("@/lib/actions/session", () => ({ clearSession: vi.fn(), continueWithSession: vi.fn() }));
vi.mock("@/lib/client-utils", () => ({ handleServerActionResponse: vi.fn() }));
vi.mock("@/lib/settled-action", () => ({ useSettledAction: () => vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("./avatar", () => ({ Avatar: () => null }));

const now = new Date("2026-12-03T12:00:00Z");
const HOUR = 60 * 60 * 1000;

// the validity of a session is checked against the current date, so freeze it at `now`,
// leaving the timers real for the tooltip
beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
});
afterAll(() => {
  vi.useRealTimers();
});

function timestamp(offset: number) {
  return { seconds: BigInt((now.getTime() + offset) / 1000), nanos: 0 };
}

function session(verifiedAt: number, expiresAt: number): Session {
  return {
    id: "session-1",
    factors: {
      user: { loginName: "jane@example.com", displayName: "Jane Doe", organizationId: "org-1" },
      password: { verifiedAt: timestamp(verifiedAt) },
    },
    expirationDate: timestamp(expiresAt),
  } as unknown as Session;
}

function renderInLocale(locale: string, messages: AbstractIntlMessages, children: React.ReactNode) {
  return render(
    <NextIntlClientProvider locale={locale} messages={messages} now={now}>
      <Tooltip.Provider>{children}</Tooltip.Provider>
    </NextIntlClientProvider>,
  );
}

describe("SessionItem", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  test("should show the relative times of a valid session in the page's language", async () => {
    renderInLocale("tr", tr, <SessionItem session={session(-2 * HOUR, 3 * HOUR)} reload={() => {}} />);

    const button = screen.getByRole("button");
    expect(button).toHaveTextContent("doğrulandı 2 saat önce");

    // the tooltip measures its trigger, which jsdom cannot do
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    fireEvent.focus(button);
    expect(await screen.findByRole("tooltip")).toHaveTextContent("3 saat sonra sona eriyor");
  });

  test("should show the relative time of an expired session in the page's language", () => {
    renderInLocale("de", de, <SessionItem session={session(-48 * HOUR, -24 * HOUR)} reload={() => {}} />);

    expect(screen.getByRole("button")).toHaveTextContent("abgelaufen vor 1 Tag");
  });
});

describe("SessionClearItem", () => {
  afterEach(cleanup);

  test("should show the last activity of a valid session in the page's language", () => {
    renderInLocale("tr", tr, <SessionClearItem session={session(-2 * HOUR, 3 * HOUR)} reload={() => {}} />);

    expect(screen.getByRole("button")).toHaveTextContent("Son aktif: 2 saat önce");
  });

  test("should show the relative time of an expired session in the page's language", () => {
    renderInLocale("de", de, <SessionClearItem session={session(-48 * HOUR, -24 * HOUR)} reload={() => {}} />);

    expect(screen.getByRole("button")).toHaveTextContent("abgelaufen vor 1 Tag");
  });
});

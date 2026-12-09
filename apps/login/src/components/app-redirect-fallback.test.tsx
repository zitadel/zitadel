import { APP_REDIRECT_EVENT } from "@/lib/client-utils";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { APP_REDIRECT_FALLBACK_DELAY_MS, AppRedirectFallback } from "./app-redirect-fallback";

vi.mock("./translated", () => ({
  Translated: ({ i18nKey }: { i18nKey: string }) => <span>{i18nKey}</span>,
}));

function announce(url: unknown) {
  act(() => {
    window.dispatchEvent(new CustomEvent(APP_REDIRECT_EVENT, { detail: url }));
  });
}

function wait() {
  act(() => {
    vi.advanceTimersByTime(APP_REDIRECT_FALLBACK_DELAY_MS);
  });
}

describe("AppRedirectFallback", () => {
  let visibility: DocumentVisibilityState;

  beforeEach(() => {
    vi.useFakeTimers();
    visibility = "visible";
    vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("offers a link to the app when the redirect did not leave the page", () => {
    const { queryByTestId } = render(<AppRedirectFallback />);
    announce("gmapp.auth://auth/?code=abc&state=xyz");

    expect(queryByTestId("app-redirect-fallback-link")).toBeNull();
    wait();

    expect(queryByTestId("app-redirect-fallback-link")?.getAttribute("href")).toBe("gmapp.auth://auth/?code=abc&state=xyz");
  });

  it("stays hidden when the app opened", () => {
    const { queryByTestId } = render(<AppRedirectFallback />);
    announce("gmapp.auth://auth/?code=abc");
    visibility = "hidden";
    wait();

    expect(queryByTestId("app-redirect-fallback-link")).toBeNull();
  });

  it("ignores web pages and unsafe URLs", () => {
    const { queryByTestId } = render(<AppRedirectFallback />);
    announce("https://app.example.com/callback?code=abc");
    announce("javascript:alert(1)");
    announce({ href: "gmapp.auth://auth/" });
    wait();

    expect(queryByTestId("app-redirect-fallback-link")).toBeNull();
  });
});

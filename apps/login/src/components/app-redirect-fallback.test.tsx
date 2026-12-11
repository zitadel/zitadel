import { handleServerActionResponse } from "@/lib/client-utils";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { APP_REDIRECT_FALLBACK_DELAY_MS, AppRedirectFallback } from "./app-redirect-fallback";

vi.mock("./translated", () => ({
  Translated: ({ i18nKey }: { i18nKey: string }) => <span>{i18nKey}</span>,
}));

function redirect(url: string) {
  act(() => {
    handleServerActionResponse({ redirect: url }, { push: vi.fn() }, vi.fn());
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
    // the navigation itself is not under test
    vi.spyOn(window, "location", "get").mockReturnValue({ href: "" } as Location);
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("offers a link to the app when the redirect did not leave the page", () => {
    const { queryByTestId } = render(<AppRedirectFallback />);
    redirect("gmapp.auth://auth/?code=abc&state=xyz");

    expect(queryByTestId("app-redirect-fallback-link")).toBeNull();
    wait();

    expect(queryByTestId("app-redirect-fallback-link")?.getAttribute("href")).toBe("gmapp.auth://auth/?code=abc&state=xyz");
  });

  it("stays hidden when the app opened", () => {
    const { queryByTestId } = render(<AppRedirectFallback />);
    redirect("gmapp.auth://auth/?code=abc");
    visibility = "hidden";
    wait();

    expect(queryByTestId("app-redirect-fallback-link")).toBeNull();
  });

  it("stays hidden for a redirect to a web page", () => {
    const { queryByTestId } = render(<AppRedirectFallback />);
    redirect("https://app.example.com/callback?code=abc");
    wait();

    expect(queryByTestId("app-redirect-fallback-link")).toBeNull();
  });
});

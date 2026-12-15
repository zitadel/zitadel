import { cleanup, render } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppSuccessLink } from "./app-success-link";

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));

const url = "com.example.app://callback?code=abc";

describe("AppSuccessLink", () => {
  let hrefSetter: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    window.sessionStorage.clear();
    hrefSetter = vi.fn();
    vi.spyOn(window, "location", "get").mockReturnValue({
      set href(value: string) {
        hrefSetter(value);
      },
    } as unknown as Location);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("renders the callback URL as a link", () => {
    const { getByTestId } = render(<AppSuccessLink requestId="oidc_1" url={url} />);

    const link = getByTestId("app-success-continue");
    expect(link.tagName).toBe("A");
    expect(link.getAttribute("href")).toBe(url);
  });

  it("redirects once on load, also in strict mode", () => {
    render(
      <StrictMode>
        <AppSuccessLink requestId="oidc_1" url={url} />
      </StrictMode>,
    );

    expect(hrefSetter).toHaveBeenCalledTimes(1);
    expect(hrefSetter).toHaveBeenCalledWith(url);
  });

  it("does not redirect again after a reload of the same request", () => {
    render(<AppSuccessLink requestId="oidc_1" url={url} />);
    cleanup();
    render(<AppSuccessLink requestId="oidc_1" url={url} />);

    expect(hrefSetter).toHaveBeenCalledTimes(1);
  });

  it("redirects for another request", () => {
    render(<AppSuccessLink requestId="oidc_1" url={url} />);
    cleanup();
    render(<AppSuccessLink requestId="oidc_2" url={url} />);

    expect(hrefSetter).toHaveBeenCalledTimes(2);
  });
});

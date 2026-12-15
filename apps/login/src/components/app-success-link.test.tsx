import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppSuccessLink } from "./app-success-link";

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));

const url = "com.example.app://callback?code=abc";

describe("AppSuccessLink", () => {
  let hrefSetter: ReturnType<typeof vi.fn>;

  beforeEach(() => {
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

  it("redirects to the app when the page loads", () => {
    render(<AppSuccessLink url={url} />);

    expect(hrefSetter).toHaveBeenCalledWith(url);
  });

  it("renders the callback URL as a plain link that stays usable after clicks", () => {
    const { getByTestId } = render(<AppSuccessLink url={url} />);

    const link = getByTestId("app-success-continue");
    expect(link.tagName).toBe("A");
    fireEvent.click(link);
    fireEvent.click(link);
    expect(link.getAttribute("href")).toBe(url);
    expect(link.hasAttribute("aria-disabled")).toBe(false);
  });
});

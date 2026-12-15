import { cleanup, render } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppSuccessForm } from "./app-success-form";

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));

describe("AppSuccessForm", () => {
  let submit: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    submit = vi.spyOn(HTMLFormElement.prototype, "submit").mockImplementation(() => {});
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it("posts the request and session to the continue endpoint", () => {
    vi.stubEnv("NEXT_PUBLIC_BASE_PATH", "");
    const { container } = render(<AppSuccessForm requestId="oidc_1" sessionId="s1" organization="o1" autoSubmit={false} />);

    const form = container.querySelector("form")!;
    expect(form.getAttribute("method")).toBe("POST");
    expect(form.getAttribute("action")).toBe("/signedin/continue");
    const fields = Object.fromEntries(new FormData(form).entries());
    expect(fields).toEqual({ requestId: "oidc_1", sessionId: "s1", organization: "o1" });
    expect(container.querySelector('button[type="submit"]')).toBeTruthy();
  });

  it("prefixes the base path", () => {
    vi.stubEnv("NEXT_PUBLIC_BASE_PATH", "/ui/v2/login");
    const { container } = render(<AppSuccessForm requestId="oidc_1" sessionId="s1" autoSubmit={false} />);

    expect(container.querySelector("form")!.getAttribute("action")).toBe("/ui/v2/login/signedin/continue");
  });

  it("submits once on mount, also in strict mode", () => {
    render(
      <StrictMode>
        <AppSuccessForm requestId="oidc_1" sessionId="s1" autoSubmit={true} />
      </StrictMode>,
    );

    expect(submit).toHaveBeenCalledTimes(1);
  });

  it("does not submit on its own when auto-submit is off", () => {
    render(<AppSuccessForm requestId="oidc_1" sessionId="s1" autoSubmit={false} />);

    expect(submit).not.toHaveBeenCalled();
  });
});

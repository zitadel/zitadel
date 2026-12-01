import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { AuthenticationMethod, AuthenticationMethodRadio } from "./authentication-method-radio";

vi.mock("next-intl", () => ({
  useTranslations: (namespace?: string) => (key: string) => `${namespace ? `${namespace}.` : ""}${key}`,
}));

describe("AuthenticationMethodRadio", () => {
  afterEach(cleanup);

  test("names the radio group with the translated method prompt", () => {
    render(<AuthenticationMethodRadio selected={AuthenticationMethod.Passkey} selectionChanged={() => {}} />);

    expect(screen.getByRole("radiogroup", { name: "register.selectMethod" })).toBeTruthy();
    expect(screen.queryByText("Server size")).toBeNull();
  });

  test("names each option with its translated method", () => {
    render(<AuthenticationMethodRadio selected={AuthenticationMethod.Passkey} selectionChanged={() => {}} />);

    expect(screen.getByRole("radio", { name: "register.methods.passkey" })).toBeTruthy();
    expect(screen.getByRole("radio", { name: "register.methods.password" })).toBeTruthy();
  });
});

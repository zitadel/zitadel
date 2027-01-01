import { checkSessionAndSetPassword } from "@/lib/actions/password";
import { handleServerActionResponse } from "@/lib/client-utils";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { create } from "@zitadel/client";
import { PasswordComplexitySettingsSchema } from "@zitadel/proto/zitadel/settings/v2/password_settings_pb";
import { afterEach, describe, expect, test, vi } from "vitest";
import { ChangePasswordForm } from "./change-password-form";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));

vi.mock("@/lib/actions/password", () => ({
  checkSessionAndSetPassword: vi.fn(),
}));

vi.mock("@/lib/client-utils", () => ({
  handleServerActionResponse: vi.fn(),
}));

const defaultComplexitySettings = create(PasswordComplexitySettingsSchema, {
  minLength: 8n,
  requiresUppercase: false,
  requiresLowercase: false,
  requiresNumber: false,
  requiresSymbol: false,
});

describe("ChangePasswordForm", () => {
  afterEach(cleanup);

  test("should autofocus the current password input on mount", () => {
    const { getByTestId } = render(
      <ChangePasswordForm
        passwordComplexitySettings={defaultComplexitySettings}
        sessionId="session-1"
        loginName="test@example.com"
      />,
    );
    expect(getByTestId("password-change-current-text-input")).toHaveFocus();
  });

  test("should pass the response of the change action on as the next step of the login", async () => {
    // the action completes the flow after the change, so the form does not send the password again
    vi.mocked(checkSessionAndSetPassword).mockResolvedValue({ redirect: "/signedin?loginName=test%40example.com" });

    const { getByTestId } = render(
      <ChangePasswordForm
        passwordComplexitySettings={defaultComplexitySettings}
        sessionId="session-1"
        loginName="test@example.com"
        requestId="oidc_123"
        organization="org-1"
      />,
    );
    fireEvent.change(getByTestId("password-change-current-text-input"), { target: { value: "OldPassword1!" } });
    fireEvent.change(getByTestId("password-change-text-input"), { target: { value: "NewPassword1!" } });
    fireEvent.change(getByTestId("password-change-confirm-text-input"), { target: { value: "NewPassword1!" } });
    await waitFor(() => expect(getByTestId("submit-button")).not.toBeDisabled());
    fireEvent.click(getByTestId("submit-button"));

    await waitFor(() =>
      expect(handleServerActionResponse).toHaveBeenCalledWith(
        { redirect: "/signedin?loginName=test%40example.com" },
        expect.anything(),
        expect.any(Function),
      ),
    );
    expect(checkSessionAndSetPassword).toHaveBeenCalledWith({
      sessionId: "session-1",
      currentPassword: "OldPassword1!",
      password: "NewPassword1!",
      organization: "org-1",
      requestId: "oidc_123",
    });
  });
});

import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { create } from "@zitadel/client";
import { LegalAndSupportSettingsSchema } from "@zitadel/proto/zitadel/settings/v2/legal_settings_pb";
import { LoginSettings } from "@zitadel/proto/zitadel/settings/v2/login_settings_pb";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { RegisterForm } from "./register-form";

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  registerUser: vi.fn(),
  saveRegistrationState: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mocks.push }),
}));

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));

vi.mock("@/lib/actions/register", () => ({
  registerUser: mocks.registerUser,
  saveRegistrationState: mocks.saveRegistrationState,
}));

vi.mock("@/lib/actions/flow", () => ({
  handleServerActionResponse: vi.fn(),
}));

vi.mock("@/lib/settled-action", () => ({
  useSettledAction: () => async (action: () => Promise<unknown>) => action(),
}));

const defaultLegal = create(LegalAndSupportSettingsSchema, {});

describe("RegisterForm", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.saveRegistrationState.mockResolvedValue(undefined);
  });

  afterEach(cleanup);

  test("should autofocus the firstname input on mount", () => {
    const { getByTestId } = render(
      <RegisterForm legal={defaultLegal} organization="org-1" idpCount={0} />,
    );

    expect(getByTestId("firstname-text-input")).toHaveFocus();
  });

  test("saves registration details before navigating without exposing them in the URL", async () => {
    const loginSettings = {
      allowLocalAuthentication: true,
    } as unknown as LoginSettings;

    const { getByTestId } = render(
      <RegisterForm
        legal={defaultLegal}
        organization="org-1"
        requestId="request-1"
        idpCount={0}
        loginSettings={loginSettings}
      />,
    );

    fireEvent.change(getByTestId("firstname-text-input"), {
      target: { value: "Jane" },
    });

    fireEvent.change(getByTestId("lastname-text-input"), {
      target: { value: "Doe" },
    });

    fireEvent.change(getByTestId("email-text-input"), {
      target: { value: "jane@example.com" },
    });

    const submitButton = getByTestId("submit-button");

    await waitFor(() => {
      expect(submitButton).toBeEnabled();
    });

    fireEvent.click(submitButton);

    await waitFor(() => {
      expect(mocks.saveRegistrationState).toHaveBeenCalledWith({
        email: "jane@example.com",
        firstName: "Jane",
        lastName: "Doe",
        organization: "org-1",
        requestId: "request-1",
      });
    });

    expect(mocks.push).toHaveBeenCalledWith("/register/password");
    expect(mocks.registerUser).not.toHaveBeenCalled();
  });

  test("does not navigate when saving registration details fails", async () => {
    mocks.saveRegistrationState.mockRejectedValue(new Error("Cookie save failed"));

    const loginSettings = {
      allowLocalAuthentication: true,
    } as unknown as LoginSettings;

    const { getByTestId } = render(
      <RegisterForm
        legal={defaultLegal}
        organization="org-1"
        idpCount={0}
        loginSettings={loginSettings}
      />,
    );

    fireEvent.change(getByTestId("firstname-text-input"), {
      target: { value: "Jane" },
    });

    fireEvent.change(getByTestId("lastname-text-input"), {
      target: { value: "Doe" },
    });

    fireEvent.change(getByTestId("email-text-input"), {
      target: { value: "jane@example.com" },
    });

    const submitButton = getByTestId("submit-button");

    await waitFor(() => {
      expect(submitButton).toBeEnabled();
    });

    fireEvent.click(submitButton);

    await waitFor(() => {
      expect(mocks.saveRegistrationState).toHaveBeenCalled();
    });

    expect(mocks.push).not.toHaveBeenCalled();
    expect(mocks.registerUser).not.toHaveBeenCalled();
  });
});

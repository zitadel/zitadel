import { resetPassword, sendPassword } from "@/lib/actions/password";
import { handleServerActionResponse } from "@/lib/client-utils";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { PasswordForm } from "./password-form";

const mockPush = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockPush }),
}));

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));

vi.mock("@/lib/actions/password", () => ({
  sendPassword: vi.fn(),
  resetPassword: vi.fn(),
}));

vi.mock("@/lib/client-utils", () => ({
  handleServerActionResponse: vi.fn(),
}));

describe("PasswordForm", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(cleanup);

  test("should autofocus the password input on mount", () => {
    const { getByTestId } = render(<PasswordForm loginSettings={undefined} loginName="test@example.com" />);
    expect(getByTestId("password-text-input")).toHaveFocus();
  });

  test("should hand the external callback of the action to the response handler once the action has settled", async () => {
    const response = { redirect: "https://app.example.com/callback?code=abc" };
    vi.mocked(sendPassword).mockResolvedValue(response);

    const { getByTestId } = render(
      <PasswordForm loginSettings={undefined} loginName="test@example.com" requestId="oidc_123" />,
    );

    fireEvent.input(getByTestId("password-text-input"), { target: { value: "Password1!" } });
    await waitFor(() => expect(getByTestId("submit-button")).not.toBeDisabled());
    fireEvent.click(getByTestId("submit-button"));

    await waitFor(() =>
      expect(handleServerActionResponse).toHaveBeenCalledWith(response, expect.anything(), expect.any(Function)),
    );
    expect(sendPassword).toHaveBeenCalledWith(
      expect.objectContaining({ loginName: "test@example.com", requestId: "oidc_123" }),
    );
  });

  test("should open the set password page with codeSent once the reset code was sent", async () => {
    vi.mocked(resetPassword).mockResolvedValue({});

    const { getByTestId } = render(<PasswordForm loginSettings={undefined} loginName="test@example.com" />);
    fireEvent.click(getByTestId("reset-button"));

    await waitFor(() => expect(mockPush).toHaveBeenCalledTimes(1));
    const params = new URLSearchParams(mockPush.mock.calls[0][0].split("?")[1]);
    expect(mockPush.mock.calls[0][0]).toMatch(/^\/password\/set\?/);
    expect(params.get("codeSent")).toBe("true");
    expect(params.get("loginName")).toBe("test@example.com");
  });

  test("should stay on the page when requesting the reset code throws", async () => {
    vi.mocked(resetPassword).mockRejectedValue(new Error("network"));

    const { getByTestId } = render(<PasswordForm loginSettings={undefined} loginName="test@example.com" />);
    fireEvent.click(getByTestId("reset-button"));

    await waitFor(() => expect(getByTestId("error")).toHaveTextContent("errors.couldNotSendResetLink"));
    expect(mockPush).not.toHaveBeenCalled();
  });
});

import { sendPassword } from "@/lib/actions/password";
import { handleServerActionResponse } from "@/lib/client-utils";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { PasswordForm } from "./password-form";

const mockPush = vi.hoisted(() => vi.fn());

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

// a spy on the real handler: the tests of the pending redirect and of the error need what it does
vi.mock("@/lib/client-utils", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/client-utils")>();
  return { ...actual, handleServerActionResponse: vi.fn(actual.handleServerActionResponse) };
});

describe("PasswordForm", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // Ends a navigation a test left pending. React commits no other transition while one is
  // pending, the form of the next test would wait for it before it handles its response.
  let finishNavigation: (() => void) | undefined;

  afterEach(async () => {
    await act(async () => finishNavigation?.());
    finishNavigation = undefined;
    mockPush.mockReset();
    cleanup();
  });

  async function enterPassword(getByTestId: (id: string) => HTMLElement) {
    fireEvent.input(getByTestId("password-text-input"), { target: { value: "Password1!" } });
    await waitFor(() => expect(getByTestId("submit-button")).toBeEnabled());
  }

  test("should autofocus the password input on mount", () => {
    const { getByTestId } = render(<PasswordForm loginSettings={undefined} loginName="test@example.com" />);
    expect(getByTestId("password-text-input")).toHaveFocus();
  });

  // A second submit checks the password again and rotates the session token while the browser
  // already loads the next step with the previous one.
  test("should not submit the password again while the redirect is pending", async () => {
    vi.mocked(sendPassword).mockResolvedValue({ redirect: "/otp/sms?loginName=test%40example.com" });
    // the navigation has not finished yet
    mockPush.mockReturnValue(new Promise<void>((resolve) => (finishNavigation = resolve)));

    const { getByTestId } = render(<PasswordForm loginSettings={undefined} loginName="test@example.com" />);
    await enterPassword(getByTestId);

    fireEvent.click(getByTestId("submit-button"));
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/otp/sms?loginName=test%40example.com"));

    expect(getByTestId("submit-button")).toBeDisabled();
    expect(getByTestId("reset-button")).toBeDisabled();

    fireEvent.click(getByTestId("submit-button"));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(sendPassword).toHaveBeenCalledTimes(1);
  });

  test("should allow another attempt after a wrong password", async () => {
    vi.mocked(sendPassword).mockResolvedValue({ error: "errors.failedToAuthenticate" });

    const { getByTestId } = render(<PasswordForm loginSettings={undefined} loginName="test@example.com" />);
    await enterPassword(getByTestId);

    fireEvent.click(getByTestId("submit-button"));
    await waitFor(() => expect(getByTestId("error")).toHaveTextContent("errors.failedToAuthenticate"));

    expect(mockPush).not.toHaveBeenCalled();
    expect(getByTestId("submit-button")).toBeEnabled();

    fireEvent.click(getByTestId("submit-button"));
    await waitFor(() => expect(sendPassword).toHaveBeenCalledTimes(2));
  });

  test("should hand the external callback of the action to the response handler once the action has settled", async () => {
    const response = { redirect: "https://app.example.com/callback?code=abc" };
    vi.mocked(sendPassword).mockResolvedValue(response);
    // the real handler would leave the page (jsdom cannot navigate)
    vi.mocked(handleServerActionResponse).mockImplementationOnce(() => true);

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
});

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { LoginOTP } from "./login-otp";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, data?: Record<string, unknown>) => (data ? `${key} ${JSON.stringify(data)}` : key),
}));

vi.mock("@/lib/actions/session", () => ({
  updateOrCreateSession: vi.fn(),
}));

vi.mock("@/lib/actions/flow", () => ({
  handleServerActionResponse: vi.fn(),
  completeFlowOrGetUrl: vi.fn(),
}));

describe("LoginOTP", () => {
  let mockUpdateOrCreateSession: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    vi.clearAllMocks();
    const { updateOrCreateSession } = await import("@/lib/actions/session");
    mockUpdateOrCreateSession = vi.mocked(updateOrCreateSession);
  });

  afterEach(cleanup);

  test("should autofocus the code input on mount", () => {
    const { getByTestId } = render(<LoginOTP method="time-based" />);
    expect(getByTestId("code-text-input")).toHaveFocus();
  });

  test("should display translated fallback error when OTP verification request rejects", async () => {
    mockUpdateOrCreateSession.mockRejectedValueOnce(new Error("network down"));

    render(<LoginOTP method="time-based" />);

    const input = screen.getByTestId("code-text-input");
    fireEvent.change(input, { target: { value: "123456" } });

    const submitButton = screen.getByTestId("submit-button");
    await waitFor(() => {
      expect(submitButton).not.toBeDisabled();
    });

    fireEvent.click(submitButton);

    await waitFor(() => {
      expect(screen.getByText("errors.couldNotVerifyCode")).toBeInTheDocument();
    });
  });

  test("should display translated fallback error when OTP challenge request rejects", async () => {
    mockUpdateOrCreateSession.mockRejectedValueOnce(new Error("challenge request failed"));

    render(<LoginOTP method="sms" />);

    expect(screen.getByRole("button", { name: "verify.resendCode" })).toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByText("errors.couldNotRequestChallenge")).toBeInTheDocument();
    });
  });

  test("should offer to restart the sign-in when the session of the step is lost", async () => {
    mockUpdateOrCreateSession.mockResolvedValueOnce({
      error: "sessionResolution.cookieMissing",
      sessionLost: true,
    });

    render(<LoginOTP method="sms" loginName="user@example.com" organization="org-1" requestId="oidc_123" />);

    await waitFor(() => {
      expect(screen.getByText("sessionResolution.cookieMissing")).toBeInTheDocument();
    });
    expect(screen.getByTestId("restart-sign-in")).toHaveAttribute(
      "href",
      "/loginname?loginName=user%40example.com&organization=org-1&requestId=oidc_123",
    );
  });

  test("should not offer to restart the sign-in for an error the user can retry", async () => {
    mockUpdateOrCreateSession.mockResolvedValueOnce({ error: "couldNotUpdateSession" });

    render(<LoginOTP method="sms" loginName="user@example.com" />);

    await waitFor(() => {
      expect(screen.getByText("couldNotUpdateSession")).toBeInTheDocument();
    });
    expect(screen.queryByTestId("restart-sign-in")).toBeNull();
  });

  // the restart link belongs to the answer that reported the lost session, not to a later error
  test.each([
    ["rejects", () => Promise.reject(new Error("network down")), "errors.couldNotVerifyCode"],
    [
      "returns an error the user can retry",
      () => Promise.resolve({ error: "couldNotUpdateSession" }),
      "couldNotUpdateSession",
    ],
  ])("should drop the restart link when a later request %s", async (_name, laterRequest, expectedError) => {
    mockUpdateOrCreateSession.mockResolvedValueOnce({ error: "sessionResolution.cookieMissing", sessionLost: true });

    render(<LoginOTP method="sms" loginName="user@example.com" />);

    await waitFor(() => {
      expect(screen.getByTestId("restart-sign-in")).toBeInTheDocument();
    });

    mockUpdateOrCreateSession.mockImplementationOnce(laterRequest);
    fireEvent.change(screen.getByTestId("code-text-input"), { target: { value: "123456" } });
    await waitFor(() => {
      expect(screen.getByTestId("submit-button")).not.toBeDisabled();
    });
    fireEvent.click(screen.getByTestId("submit-button"));

    await waitFor(() => {
      expect(screen.getByText(expectedError)).toBeInTheDocument();
    });
    expect(screen.queryByTestId("restart-sign-in")).toBeNull();
  });

  describe("SMS resend cooldown", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    test("disables resend and counts down after the code was sent", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      mockUpdateOrCreateSession.mockResolvedValue({ sessionId: "session-1", retryAfterSeconds: 2 });

      render(<LoginOTP method="sms" />);

      const resendButton = screen.getByTestId("resend-button");
      await waitFor(() => expect(resendButton).toHaveTextContent('verify.resendCodeIn {"seconds":2}'));
      expect(resendButton).toBeDisabled();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });
      expect(resendButton).toHaveTextContent('verify.resendCodeIn {"seconds":1}');

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });
      expect(resendButton).toHaveTextContent(/^verify\.resendCode$/);
      expect(resendButton).not.toBeDisabled();
    });

    test("catches up with the time that passed while the timer was suspended", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      mockUpdateOrCreateSession.mockResolvedValue({ sessionId: "session-1", retryAfterSeconds: 30 });

      render(<LoginOTP method="sms" />);

      const resendButton = screen.getByTestId("resend-button");
      await waitFor(() => expect(resendButton).toHaveTextContent('verify.resendCodeIn {"seconds":30}'));

      // the clock moves on while no timer fires, like in a suspended tab
      vi.setSystemTime(Date.now() + 60_000);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });

      expect(resendButton).toHaveTextContent(/^verify\.resendCode$/);
      expect(resendButton).not.toBeDisabled();
    });

    test("exposes the countdown in the button's accessible name", async () => {
      mockUpdateOrCreateSession.mockResolvedValue({ sessionId: "session-1", retryAfterSeconds: 25 });

      render(<LoginOTP method="sms" />);

      expect(await screen.findByRole("button", { name: 'verify.resendCodeIn {"seconds":25}' })).toBeDisabled();
    });

    test("shows the countdown instead of an error when the server refuses within the cooldown", async () => {
      mockUpdateOrCreateSession.mockResolvedValue({ retryAfterSeconds: 25 });

      render(<LoginOTP method="sms" />);

      const resendButton = screen.getByTestId("resend-button");
      await waitFor(() => expect(resendButton).toHaveTextContent('verify.resendCodeIn {"seconds":25}'));
      expect(resendButton).toBeDisabled();
      expect(screen.queryByTestId("error")).not.toBeInTheDocument();
    });

    test("counts down for e-mail codes when the server reports a cooldown", async () => {
      mockUpdateOrCreateSession.mockResolvedValue({ sessionId: "session-1", retryAfterSeconds: 25 });

      render(<LoginOTP method="email" />);

      const resendButton = screen.getByTestId("resend-button");
      await waitFor(() => expect(resendButton).toHaveTextContent('verify.resendCodeIn {"seconds":25}'));
      expect(resendButton).toBeDisabled();
    });

    test("does not start a countdown for email codes when the server reports no cooldown", async () => {
      mockUpdateOrCreateSession.mockResolvedValue({ sessionId: "session-1" });

      render(<LoginOTP method="email" />);

      await waitFor(() => expect(mockUpdateOrCreateSession).toHaveBeenCalledTimes(1));
      const resendButton = screen.getByTestId("resend-button");
      await waitFor(() => expect(resendButton).not.toBeDisabled());
      expect(resendButton).toHaveTextContent(/^verify\.resendCode$/);
    });
  });
});

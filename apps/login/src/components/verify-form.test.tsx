import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { VerifyForm } from "./verify-form";

const navigation = vi.hoisted(() => ({
  replace: vi.fn(),
  searchParams: "",
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: navigation.replace }),
  usePathname: () => "/verify",
  useSearchParams: () => new URLSearchParams(navigation.searchParams),
}));

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));

vi.mock("@/lib/actions/verify", () => ({
  sendVerification: vi.fn(),
  resendVerification: vi.fn(),
}));

describe("VerifyForm", () => {
  let mockSendVerification: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    vi.clearAllMocks();
    navigation.searchParams = "";

    const { sendVerification } = await import("@/lib/actions/verify");
    mockSendVerification = vi.mocked(sendVerification);
    mockSendVerification.mockResolvedValue({ redirect: "/success" });
  });

  afterEach(cleanup);

  describe("Input Focus", () => {
    test("should autofocus the code input on mount", () => {
      const { getByTestId } = render(<VerifyForm userId="user-1" code="" isInvite={false} submit={false} />);
      expect(getByTestId("code-text-input")).toHaveFocus();
    });
  });

  describe("Auto-submit Behavior", () => {
    test("should call sendVerification automatically when submit=true", async () => {
      render(<VerifyForm userId="user-1" code="123456" isInvite={false} submit={true} />);

      await waitFor(() => {
        expect(mockSendVerification).toHaveBeenCalledWith(
          expect.objectContaining({
            code: "123456",
            userId: "user-1",
          }),
        );
      });
    });

    test("should prefill code but not auto-submit when submit=false", () => {
      render(<VerifyForm userId="user-1" code="123456" isInvite={false} submit={false} />);

      const input = screen.getByTestId("code-text-input");
      expect(input).toHaveValue("123456");

      const submitButton = screen.getByTestId("submit-button");
      expect(submitButton).toBeInTheDocument();

      expect(mockSendVerification).not.toHaveBeenCalled();
    });
  });

  describe("Resend", () => {
    test("should clear the code from the field and the URL after a resend", async () => {
      navigation.searchParams = "code=OLD123&userId=user-1&invite=true";
      const { resendVerification } = await import("@/lib/actions/verify");
      vi.mocked(resendVerification).mockResolvedValue({});

      render(<VerifyForm userId="user-1" code="OLD123" isInvite={true} submit={false} />);
      expect(screen.getByTestId("code-text-input")).toHaveValue("OLD123");

      fireEvent.click(screen.getByTestId("resend-button"));

      await waitFor(() => {
        expect(navigation.replace).toHaveBeenCalledWith("/verify?userId=user-1&invite=true&codeSent=true");
      });
      expect(screen.getByTestId("code-text-input")).toHaveValue("");
      expect(screen.getByTestId("submit-button")).toBeDisabled();
      expect(mockSendVerification).not.toHaveBeenCalled();
    });
  });
});

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { RegisterPasskey } from "./register-passkey";

const push = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push }),
}));

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));

vi.mock("@/lib/actions/passkeys", () => ({
  registerPasskeyLink: vi.fn(),
  verifyPasskeyRegistration: vi.fn(),
}));

describe("RegisterPasskey", () => {
  let registerPasskeyLink: any;
  let verifyPasskeyRegistration: any;

  beforeEach(async () => {
    vi.clearAllMocks();
    const actions = await import("@/lib/actions/passkeys");
    registerPasskeyLink = vi.mocked(actions.registerPasskeyLink);
    verifyPasskeyRegistration = vi.mocked(actions.verifyPasskeyRegistration);

    registerPasskeyLink.mockResolvedValue({
      passkeyId: "passkey-1",
      publicKeyCredentialCreationOptions: { publicKey: { challenge: "Y2hhbGxlbmdl", user: { id: "dXNlcg" } } },
    });
    verifyPasskeyRegistration.mockResolvedValue({ loginName: "user@example.com" });

    const buffer = new Uint8Array([1, 2, 3]).buffer;
    Object.defineProperty(navigator, "credentials", {
      configurable: true,
      value: {
        create: vi.fn().mockResolvedValue({
          id: "cred-1",
          type: "public-key",
          rawId: buffer,
          response: { attestationObject: buffer, clientDataJSON: buffer },
        }),
      },
    });
  });

  afterEach(cleanup);

  test("uses the emailed code instead of a session in the browser", async () => {
    render(<RegisterPasskey sessionId="session-1" userId="user-1" code="code" codeId="code-id" isPrompt={false} />);

    await waitFor(() => expect(verifyPasskeyRegistration).toHaveBeenCalled());

    expect(registerPasskeyLink).toHaveBeenCalledWith({ userId: "user-1", code: "code", codeId: "code-id" });
    expect(verifyPasskeyRegistration).toHaveBeenCalledWith(
      expect.objectContaining({ passkeyId: "passkey-1", sessionId: undefined, userId: "user-1" }),
    );
    // the sign-in continues with the code's user, not with the session in the browser
    await waitFor(() => expect(push).toHaveBeenCalled());
    const url = new URLSearchParams(push.mock.calls[0][0].split("?")[1]);
    expect(url.get("sessionId")).toBeNull();
    expect(url.get("userId")).toBe("user-1");
    expect(url.get("loginName")).toBe("user@example.com");
  });

  test("uses the session when there is no code", async () => {
    render(<RegisterPasskey sessionId="session-1" isPrompt={false} />);

    const submit = screen.getByTestId("submit-button");
    await waitFor(() => expect(submit).not.toBeDisabled());
    fireEvent.click(submit);

    await waitFor(() => expect(verifyPasskeyRegistration).toHaveBeenCalled());

    expect(registerPasskeyLink).toHaveBeenCalledWith({ sessionId: "session-1" });
    expect(verifyPasskeyRegistration).toHaveBeenCalledWith(expect.objectContaining({ sessionId: "session-1" }));
    await waitFor(() => expect(push).toHaveBeenCalled());
    expect(new URLSearchParams(push.mock.calls[0][0].split("?")[1]).get("sessionId")).toBe("session-1");
  });

  test("shows the error and stays on the page when the verification is rejected", async () => {
    verifyPasskeyRegistration.mockResolvedValue({ error: "You have to verify your second factor first" });

    render(<RegisterPasskey sessionId="session-1" isPrompt={false} />);

    const submit = screen.getByTestId("submit-button");
    await waitFor(() => expect(submit).not.toBeDisabled());
    fireEvent.click(submit);

    await waitFor(() => expect(screen.getByText("You have to verify your second factor first")).toBeInTheDocument());
    expect(push).not.toHaveBeenCalled();
  });

  describe("Single passkey ceremony", () => {
    const credential = () => {
      const buffer = new Uint8Array([1, 2, 3]).buffer;
      return {
        id: "cred-1",
        type: "public-key",
        rawId: buffer,
        response: { attestationObject: buffer, clientDataJSON: buffer },
      };
    };

    const notAllowed = () => Object.assign(new Error("cancelled"), { name: "NotAllowedError" });

    // Keeps navigator.credentials.create pending, as while the browser's passkey prompt is open.
    const holdPrompt = () => {
      const prompt: {
        signal?: AbortSignal;
        resolve: (value: unknown) => void;
        reject: (reason: unknown) => void;
      } = { resolve: () => {}, reject: () => {} };
      vi.mocked(navigator.credentials.create).mockImplementation(
        (options?: CredentialCreationOptions) =>
          new Promise((resolve, reject) => {
            prompt.signal = options?.signal ?? undefined;
            prompt.resolve = resolve as (value: unknown) => void;
            prompt.reject = reject;
          }),
      );
      return prompt;
    };

    const renderWithCode = () => render(<RegisterPasskey userId="user-1" code="code" codeId="code-id" isPrompt={true} />);

    test("keeps Continue disabled and starts no second registration while the prompt is open", async () => {
      const prompt = holdPrompt();
      renderWithCode();
      const submit = screen.getByTestId("submit-button");

      await waitFor(() => expect(navigator.credentials.create).toHaveBeenCalledTimes(1));
      expect(submit).toBeDisabled();

      fireEvent.click(submit);
      fireEvent.click(submit);

      expect(registerPasskeyLink).toHaveBeenCalledTimes(1);
      expect(navigator.credentials.create).toHaveBeenCalledTimes(1);

      await act(async () => {
        prompt.reject(notAllowed());
      });

      await waitFor(() => expect(submit).not.toBeDisabled());
      expect(screen.getByText("Passkey registration was cancelled or timed out")).toBeInTheDocument();
      expect(verifyPasskeyRegistration).not.toHaveBeenCalled();
    });

    test("opens the prompt again for the started registration after a cancelled prompt", async () => {
      vi.mocked(navigator.credentials.create).mockRejectedValueOnce(notAllowed());
      renderWithCode();
      const submit = screen.getByTestId("submit-button");

      await waitFor(() => expect(screen.getByText("Passkey registration was cancelled or timed out")).toBeInTheDocument());
      await waitFor(() => expect(submit).not.toBeDisabled());

      fireEvent.click(submit);

      await waitFor(() => expect(verifyPasskeyRegistration).toHaveBeenCalled());
      // the emailed code started one registration only, and the retry completes that one
      expect(registerPasskeyLink).toHaveBeenCalledTimes(1);
      expect(navigator.credentials.create).toHaveBeenCalledTimes(2);
      expect(verifyPasskeyRegistration).toHaveBeenCalledWith(
        expect.objectContaining({ passkeyId: "passkey-1", userId: "user-1" }),
      );
      await waitFor(() => expect(push).toHaveBeenCalled());
    });

    test("starts a new registration when the registration failed", async () => {
      registerPasskeyLink.mockRejectedValueOnce(new Error("unavailable"));
      renderWithCode();
      const submit = screen.getByTestId("submit-button");

      await waitFor(() => expect(screen.getByText("Could not register passkey")).toBeInTheDocument());
      await waitFor(() => expect(submit).not.toBeDisabled());
      expect(navigator.credentials.create).not.toHaveBeenCalled();

      fireEvent.click(submit);

      await waitFor(() => expect(verifyPasskeyRegistration).toHaveBeenCalled());
      expect(registerPasskeyLink).toHaveBeenCalledTimes(2);
    });

    test("starts a new registration after a credential was sent for the previous one", async () => {
      verifyPasskeyRegistration.mockResolvedValueOnce({ error: "You have to verify your second factor first" });
      render(<RegisterPasskey sessionId="session-1" isPrompt={false} />);
      const submit = screen.getByTestId("submit-button");

      await waitFor(() => expect(submit).not.toBeDisabled());
      fireEvent.click(submit);
      await waitFor(() => expect(screen.getByText("You have to verify your second factor first")).toBeInTheDocument());
      await waitFor(() => expect(submit).not.toBeDisabled());

      fireEvent.click(submit);

      await waitFor(() => expect(verifyPasskeyRegistration).toHaveBeenCalledTimes(2));
      expect(registerPasskeyLink).toHaveBeenCalledTimes(2);
    });

    test("registers once and opens a single prompt under strict mode", async () => {
      const prompt = holdPrompt();

      render(
        <StrictMode>
          <RegisterPasskey userId="user-1" code="code" codeId="code-id" isPrompt={false} />
        </StrictMode>,
      );

      await waitFor(() => expect(navigator.credentials.create).toHaveBeenCalledTimes(1));
      expect(registerPasskeyLink).toHaveBeenCalledTimes(1);
      expect(prompt.signal?.aborted).toBe(false);
    });

    test("aborts the open prompt when skipping", async () => {
      const prompt = holdPrompt();
      renderWithCode();

      await waitFor(() => expect(navigator.credentials.create).toHaveBeenCalledTimes(1));
      expect(prompt.signal?.aborted).toBe(false);

      fireEvent.click(screen.getByText("set.skip"));

      expect(prompt.signal?.aborted).toBe(true);
      expect(push).toHaveBeenCalledWith(expect.stringMatching(/^\/passkey\?/));

      // A late result of the aborted prompt is ignored.
      await act(async () => {
        prompt.resolve(credential());
      });
      expect(verifyPasskeyRegistration).not.toHaveBeenCalled();
    });

    test("aborts the open prompt when the page is left another way", async () => {
      const prompt = holdPrompt();
      const { unmount } = renderWithCode();

      await waitFor(() => expect(navigator.credentials.create).toHaveBeenCalledTimes(1));

      // Back, or any other navigation, unmounts the component.
      unmount();
      expect(prompt.signal?.aborted).toBe(true);

      await act(async () => {
        prompt.resolve(credential());
      });
      expect(verifyPasskeyRegistration).not.toHaveBeenCalled();
    });

    test("keeps Continue disabled while continuing to the sign-in", async () => {
      renderWithCode();

      await waitFor(() => expect(push).toHaveBeenCalled());
      expect(screen.getByTestId("submit-button")).toBeDisabled();
    });
  });
});

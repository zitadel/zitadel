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

const registration = () => ({
  passkeyId: "passkey-1",
  publicKeyCredentialCreationOptions: {
    publicKey: {
      challenge: "Y2hhbGxlbmdl",
      user: { id: "dXNlcg" },
      excludeCredentials: [{ id: "Y3JlZA", type: "public-key" }],
    },
  },
});

const buffer = new Uint8Array([1, 2, 3]).buffer;
const credential = {
  id: "cred-1",
  type: "public-key",
  rawId: buffer,
  response: { attestationObject: buffer, clientDataJSON: buffer },
};

const domError = (name: string) => Object.assign(new Error(name), { name });

describe("RegisterPasskey", () => {
  let registerPasskeyLink: any;
  let verifyPasskeyRegistration: any;
  let create: ReturnType<typeof vi.fn>;
  // The page keeps the registration of an emailed code for the document, so each test gets its own code.
  let codeId: string;
  let codeCount = 0;
  const codeProps = () => ({ userId: "user-1", code: "code", codeId });
  const tapContinue = () => fireEvent.click(screen.getByTestId("submit-button"));

  // Keeps navigator.credentials.create() pending until the test settles it.
  const holdPrompt = () => {
    const prompt: {
      signal?: AbortSignal;
      resolve: (value: unknown) => void;
      reject: (reason: unknown) => void;
    } = { resolve: () => {}, reject: () => {} };
    create.mockImplementation(
      (options: CredentialCreationOptions) =>
        new Promise((resolve, reject) => {
          prompt.signal = options.signal ?? undefined;
          prompt.resolve = resolve;
          prompt.reject = reject;
        }),
    );
    return prompt;
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    codeId = `code-id-${++codeCount}`;
    const actions = await import("@/lib/actions/passkeys");
    registerPasskeyLink = vi.mocked(actions.registerPasskeyLink);
    verifyPasskeyRegistration = vi.mocked(actions.verifyPasskeyRegistration);

    registerPasskeyLink.mockImplementation(async () => registration());
    verifyPasskeyRegistration.mockResolvedValue({ loginName: "user@example.com" });

    create = vi.fn().mockResolvedValue(credential);
    Object.defineProperty(navigator, "credentials", {
      configurable: true,
      value: { create },
    });
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(cleanup);

  test("uses the emailed code instead of a session in the browser", async () => {
    render(<RegisterPasskey sessionId="session-1" {...codeProps()} isPrompt={false} />);
    tapContinue();

    await waitFor(() => expect(verifyPasskeyRegistration).toHaveBeenCalled());

    expect(registerPasskeyLink).toHaveBeenCalledWith(codeProps());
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
    expect(registerPasskeyLink).not.toHaveBeenCalled();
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
    expect(submit).not.toBeDisabled();
  });

  describe("one ceremony at a time", () => {
    // a ceremony started on mount would spend the code again on every remount or reload
    test("starts nothing until Continue is tapped, also with an emailed code", async () => {
      render(<RegisterPasskey {...codeProps()} isPrompt={false} />);
      const submit = screen.getByTestId("submit-button");

      expect(submit).not.toBeDisabled();
      await act(async () => {});
      expect(registerPasskeyLink).not.toHaveBeenCalled();
      expect(create).not.toHaveBeenCalled();
    });

    test("keeps Continue disabled and starts no second registration while the prompt is open", async () => {
      const prompt = holdPrompt();

      render(<RegisterPasskey {...codeProps()} isPrompt={false} />);
      const submit = screen.getByTestId("submit-button");
      fireEvent.click(submit);

      await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
      expect(submit).toBeDisabled();

      // iOS Safari passes taps to the page while the passkey sheet is open
      fireEvent.click(submit);
      fireEvent.click(submit);
      expect(registerPasskeyLink).toHaveBeenCalledTimes(1);
      expect(create).toHaveBeenCalledTimes(1);

      await act(async () => {
        prompt.resolve(credential);
      });
      await waitFor(() => expect(push).toHaveBeenCalledTimes(1));
      expect(registerPasskeyLink).toHaveBeenCalledTimes(1);
    });

    test("keeps Continue disabled while a ceremony started by Continue is open", async () => {
      const prompt = holdPrompt();

      render(<RegisterPasskey sessionId="session-1" isPrompt={false} />);
      const submit = screen.getByTestId("submit-button");
      expect(submit).not.toBeDisabled();

      fireEvent.click(submit);
      fireEvent.click(submit);

      await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
      expect(submit).toBeDisabled();
      expect(registerPasskeyLink).toHaveBeenCalledTimes(1);

      await act(async () => {
        prompt.reject(domError("NotAllowedError"));
      });
      await waitFor(() => expect(submit).not.toBeDisabled());
    });

    test("keeps Continue disabled while navigating after a successful registration", async () => {
      render(<RegisterPasskey {...codeProps()} isPrompt={false} />);
      tapContinue();

      await waitFor(() => expect(push).toHaveBeenCalledTimes(1));
      expect(screen.getByTestId("submit-button")).toBeDisabled();
    });

    test("re-enables Continue when the page is restored from the back/forward cache", async () => {
      render(<RegisterPasskey {...codeProps()} isPrompt={false} />);
      const submit = screen.getByTestId("submit-button");
      fireEvent.click(submit);

      await waitFor(() => expect(push).toHaveBeenCalledTimes(1));
      expect(submit).toBeDisabled();

      const pageShow = new Event("pageshow");
      Object.defineProperty(pageShow, "persisted", { value: true });
      act(() => {
        window.dispatchEvent(pageShow);
      });
      expect(submit).not.toBeDisabled();
    });

    test("starts a single registration and prompt under strict mode", async () => {
      const prompt = holdPrompt();

      render(
        <StrictMode>
          <RegisterPasskey {...codeProps()} isPrompt={false} />
        </StrictMode>,
      );
      tapContinue();

      await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
      expect(registerPasskeyLink).toHaveBeenCalledTimes(1);
      expect(prompt.signal?.aborted).toBe(false);
    });

    test("aborts the open prompt when skipping", async () => {
      const prompt = holdPrompt();

      render(<RegisterPasskey {...codeProps()} isPrompt={true} />);
      tapContinue();
      await waitFor(() => expect(create).toHaveBeenCalledTimes(1));

      fireEvent.click(screen.getByText("set.skip"));
      expect(prompt.signal?.aborted).toBe(true);
      expect(push).toHaveBeenCalledTimes(1);

      // a late result of the aborted prompt is ignored
      await act(async () => {
        prompt.resolve(credential);
      });
      expect(verifyPasskeyRegistration).not.toHaveBeenCalled();
      expect(push).toHaveBeenCalledTimes(1);
    });

    test("aborts the open prompt when the page is left another way", async () => {
      const prompt = holdPrompt();

      const { unmount } = render(<RegisterPasskey {...codeProps()} isPrompt={false} />);
      tapContinue();
      await waitFor(() => expect(create).toHaveBeenCalledTimes(1));

      unmount();
      expect(prompt.signal?.aborted).toBe(true);

      await act(async () => {
        prompt.resolve(credential);
      });
      expect(verifyPasskeyRegistration).not.toHaveBeenCalled();
    });
  });

  describe("emailed code", () => {
    // The server uses up the code when the registration starts, so a retry must not start another.
    test("reuses the registration of the code when Continue retries a refused prompt", async () => {
      create.mockRejectedValueOnce(domError("NotAllowedError"));

      render(<RegisterPasskey {...codeProps()} isPrompt={false} />);
      const submit = screen.getByTestId("submit-button");
      fireEvent.click(submit);

      await waitFor(() => expect(screen.getByText("set.errors.registrationCancelled")).toBeInTheDocument());
      expect(submit).not.toBeDisabled();

      fireEvent.click(submit);

      await waitFor(() => expect(push).toHaveBeenCalledTimes(1));
      expect(registerPasskeyLink).toHaveBeenCalledTimes(1);
      expect(create).toHaveBeenCalledTimes(2);
      // the retry gets the same, unmodified options
      const [first, second] = create.mock.calls.map(([options]) => options.publicKey);
      expect(new Uint8Array(second.challenge)).toEqual(new Uint8Array(first.challenge));
      expect(new Uint8Array(second.excludeCredentials[0].id)).toEqual(new Uint8Array(first.excludeCredentials[0].id));
      expect(verifyPasskeyRegistration).toHaveBeenCalledWith(expect.objectContaining({ passkeyId: "passkey-1" }));
    });

    // e.g. React recovering from a hydration error while the prompt is open
    test("reuses the registration of the code when the page mounts again", async () => {
      const prompt = holdPrompt();

      const { unmount } = render(<RegisterPasskey {...codeProps()} isPrompt={false} />);
      tapContinue();
      await waitFor(() => expect(create).toHaveBeenCalledTimes(1));

      unmount();
      expect(prompt.signal?.aborted).toBe(true);
      create.mockResolvedValue(credential);

      render(<RegisterPasskey {...codeProps()} isPrompt={false} />);
      tapContinue();

      await waitFor(() => expect(push).toHaveBeenCalledTimes(1));
      expect(registerPasskeyLink).toHaveBeenCalledTimes(1);
      expect(create).toHaveBeenCalledTimes(2);
      expect(verifyPasskeyRegistration).toHaveBeenCalledTimes(1);
    });

    test("shows the server's message for a used or expired link", async () => {
      registerPasskeyLink.mockResolvedValue({ error: "set.errors.linkInvalid" });

      render(<RegisterPasskey {...codeProps()} isPrompt={false} />);
      tapContinue();

      await waitFor(() => expect(screen.getByText("set.errors.linkInvalid")).toBeInTheDocument());
      expect(create).not.toHaveBeenCalled();
      expect(screen.getByTestId("submit-button")).not.toBeDisabled();
    });

    // a network error or any other failure does not claim that the link is used up
    test("shows a generic message when the registration request fails", async () => {
      registerPasskeyLink.mockRejectedValue(new Error("network"));

      render(<RegisterPasskey {...codeProps()} isPrompt={false} />);
      tapContinue();

      await waitFor(() => expect(screen.getByText("set.errors.couldNotRegister")).toBeInTheDocument());
      expect(screen.queryByText("set.errors.linkInvalid")).toBeNull();
      expect(create).not.toHaveBeenCalled();
    });

    test("tries a failed registration again on Continue", async () => {
      registerPasskeyLink.mockResolvedValueOnce({ error: "Could not create session" });

      render(<RegisterPasskey {...codeProps()} isPrompt={false} />);
      const submit = screen.getByTestId("submit-button");
      fireEvent.click(submit);

      await waitFor(() => expect(screen.getByText("Could not create session")).toBeInTheDocument());
      fireEvent.click(submit);

      await waitFor(() => expect(push).toHaveBeenCalledTimes(1));
      expect(registerPasskeyLink).toHaveBeenCalledTimes(2);
    });
  });

  describe("errors of the passkey prompt", () => {
    test.each([
      ["NotAllowedError", "set.errors.registrationCancelled"],
      ["InvalidStateError", "set.errors.alreadyRegistered"],
      ["UnknownError", "set.errors.registrationFailed"],
    ])("shows a message for %s", async (name, message) => {
      create.mockRejectedValue(domError(name));

      render(<RegisterPasskey sessionId="session-1" isPrompt={false} />);
      fireEvent.click(screen.getByTestId("submit-button"));

      await waitFor(() => expect(screen.getByText(message)).toBeInTheDocument());
      expect(verifyPasskeyRegistration).not.toHaveBeenCalled();
      expect(screen.getByTestId("submit-button")).not.toBeDisabled();
    });

    test("shows a message when the prompt returns no credential", async () => {
      create.mockResolvedValue(null);

      render(<RegisterPasskey sessionId="session-1" isPrompt={false} />);
      fireEvent.click(screen.getByTestId("submit-button"));

      await waitFor(() => expect(screen.getByText("set.errors.registrationFailed")).toBeInTheDocument());
    });

    test("shows a message when the verification request fails", async () => {
      verifyPasskeyRegistration.mockRejectedValue(new Error("network"));

      render(<RegisterPasskey sessionId="session-1" isPrompt={false} />);
      fireEvent.click(screen.getByTestId("submit-button"));

      await waitFor(() => expect(screen.getByText("set.errors.couldNotVerify")).toBeInTheDocument());
      expect(push).not.toHaveBeenCalled();
    });
  });
});

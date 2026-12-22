/**
 * Unit tests for the isSessionValid function.
 *
 * This test suite covers the comprehensive session validation logic including:
 * - Session expiration checks
 * - User presence validation
 * - Authentication factor verification (password, passkey, IDP)
 * - MFA validation using the shared shouldEnforceMFA function from verify-helper
 * - Passkey authentication inherently satisfies MFA requirements
 * - MFA validation with configured authentication methods (TOTP, OTP Email/SMS, U2F)
 * - MFA validation with login settings (forceMfa, forceMfaLocalOnly)
 * - Email verification when EMAIL_VERIFICATION environment variable is enabled
 * - Edge cases like sessions without expiration date
 */

import * as cookiesModule from "@/lib/server/cookies";
import {
  getPendingPasswordChange,
  getSessionValidity,
  isSessionValid,
  loadMostRecentSession,
  loadSessionById,
  resolveMostRecentSession,
  resolveSessionById,
  SESSION_RESOLUTION_MESSAGE_KEYS,
} from "@/lib/server/session";
import * as verifyHelperModule from "@/lib/server/verify-helper";
import * as zitadelModule from "@/lib/server/zitadel";
import { Code, ConnectError } from "@connectrpc/connect";
import { timestampDate } from "@zitadel/client";
import { AuthenticationMethodType } from "@zitadel/proto/zitadel/user/v2/user_service_pb";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const mockLogger = vi.hoisted(() => ({
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));

vi.mock("@/lib/server/logger", () => ({
  createLogger: () => mockLogger,
}));

vi.mock("@zitadel/client", () => ({
  timestampDate: vi.fn(),
}));

vi.mock("@/lib/server/zitadel", () => ({
  listAuthenticationMethodTypes: vi.fn(),
  getLoginSettings: vi.fn(),
  getUserByID: vi.fn(),
  getPasswordExpirySettings: vi.fn(),
  getSession: vi.fn(),
}));

vi.mock("@/lib/server/cookies", () => ({
  explainSessionCookieMiss: vi.fn(),
  getMostRecentCookieWithLoginname: vi.fn(),
  getSessionCookieById: vi.fn(),
}));

vi.mock("@/lib/server/verify-helper", () => ({
  shouldEnforceMFA: vi.fn(),
  checkPasswordChangeRequired: vi.fn(),
}));

const originalEnv = process.env;

describe("isSessionValid", () => {
  const mockServiceUrl = "https://zitadel-abc123.zitadel.cloud";
  const mockUserId = "test-user-id";
  const mockOrganizationId = "test-org-id";

  beforeEach(() => {
    vi.clearAllMocks();
    process.env = { ...originalEnv };
    // @ts-ignore - delete is OK for test environment variables
    delete process.env.EMAIL_VERIFICATION;

    // clearAllMocks keeps return values: no password change is pending unless a test says so.
    vi.mocked(verifyHelperModule.checkPasswordChangeRequired).mockReturnValue(undefined);
    // a test that loads a user who must change the password must not leak it into the next tests
    vi.mocked(zitadelModule.getUserByID).mockReset();
    vi.mocked(zitadelModule.getPasswordExpirySettings).mockReset();

    // Setup timestampDate mock to match actual behavior:
    // - Returns Invalid Date for malformed timestamps (empty object, invalid seconds)
    // - Throws for null/undefined
    // - Returns valid Date for proper timestamps
    vi.mocked(timestampDate).mockImplementation((timestamp: any) => {
      if (timestamp === null || timestamp === undefined) {
        throw new TypeError(`Cannot read properties of ${timestamp} (reading 'seconds')`);
      }
      if (!timestamp.seconds || typeof timestamp.seconds !== "bigint") {
        return new Date("invalid"); // Returns Invalid Date for malformed timestamps
      }
      return new Date(Number(timestamp.seconds) * 1000);
    });
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  const createMockTimestamp = (offsetMs = 3600000): any => ({
    seconds: BigInt(Math.floor((Date.now() + offsetMs) / 1000)),
  });

  const createMockSession = (overrides: any = {}): any => {
    const futureTimestamp = createMockTimestamp();

    const defaultSession = {
      id: "session-id",
      expirationDate: futureTimestamp,
      factors: {
        user: {
          id: mockUserId,
          organizationId: mockOrganizationId,
          loginName: "test@example.com",
          displayName: "Test User",
          verifiedAt: futureTimestamp,
        },
        password: {
          verifiedAt: futureTimestamp,
        },
      },
      ...overrides,
    };

    return defaultSession;
  };

  describe("when session has no user", () => {
    test("should return false and log warning", async () => {
      const consoleSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      const session = createMockSession({
        factors: undefined,
      });

      const result = await isSessionValid({ serviceConfig: { baseUrl: mockServiceUrl }, session });

      expect(result).toBe(false);
      expect(result).toBe(false);
      expect(consoleSpy).not.toHaveBeenCalled();
      consoleSpy.mockRestore();
    });
  });

  describe("when session is expired", () => {
    test("should return false and log warning", async () => {
      const consoleSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      const session = createMockSession({
        expirationDate: createMockTimestamp(-3600000), // 1 hour ago
      });

      vi.mocked(zitadelModule.listAuthenticationMethodTypes).mockResolvedValue({
        authMethodTypes: [],
      } as any);

      const result = await isSessionValid({ serviceConfig: { baseUrl: mockServiceUrl }, session });

      expect(result).toBe(false);
      expect(result).toBe(false);
      expect(consoleSpy).toHaveBeenCalledWith("[Session] Session is expired", expect.any(String));
      consoleSpy.mockRestore();
    });
  });

  describe("when session has no valid authentication factors", () => {
    test("should return false when no password, passkey, or IDP verification", async () => {
      const session = createMockSession({
        factors: {
          user: {
            id: mockUserId,
            organizationId: mockOrganizationId,
            loginName: "test@example.com",
            displayName: "Test User",
            verifiedAt: createMockTimestamp(),
          },
          // No password, webAuthN, or intent factors
        },
      });

      vi.mocked(zitadelModule.listAuthenticationMethodTypes).mockResolvedValue({
        authMethodTypes: [],
      } as any);

      const result = await isSessionValid({ serviceConfig: { baseUrl: mockServiceUrl }, session });

      expect(result).toBe(false);
    });
  });

  describe("MFA validation with configured authentication methods", () => {
    test("should return true when TOTP is configured and verified with MFA required", async () => {
      const verifiedTimestamp = createMockTimestamp();
      const session = createMockSession({
        factors: {
          user: {
            id: mockUserId,
            organizationId: mockOrganizationId,
            loginName: "test@example.com",
            displayName: "Test User",
            verifiedAt: verifiedTimestamp,
          },
          password: {
            verifiedAt: verifiedTimestamp,
          },
          totp: {
            verifiedAt: verifiedTimestamp,
          },
        },
      });

      vi.mocked(zitadelModule.getLoginSettings).mockResolvedValue({
        forceMfa: true,
        forceMfaLocalOnly: false,
      } as any);

      const result = await isSessionValid({ serviceConfig: { baseUrl: mockServiceUrl }, session });

      expect(result).toBe(true);
    });

    test("should return true when TOTP is configured but not verified and MFA is not required", async () => {
      const verifiedTimestamp = createMockTimestamp();
      const session = createMockSession({
        factors: {
          user: {
            id: mockUserId,
            organizationId: mockOrganizationId,
            loginName: "test@example.com",
            displayName: "Test User",
            verifiedAt: verifiedTimestamp,
          },
          password: {
            verifiedAt: verifiedTimestamp,
          },
          // No TOTP verification
        },
      });

      vi.mocked(zitadelModule.getLoginSettings).mockResolvedValue({
        forceMfa: false,
        forceMfaLocalOnly: false,
      } as any);

      const result = await isSessionValid({ serviceConfig: { baseUrl: mockServiceUrl }, session });

      expect(result).toBe(true);
    });

    test("should return false when TOTP is configured but not verified and MFA is required", async () => {
      const consoleSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      const verifiedTimestamp = createMockTimestamp();
      const session = createMockSession({
        factors: {
          user: {
            id: mockUserId,
            organizationId: mockOrganizationId,
            loginName: "test@example.com",
            displayName: "Test User",
            verifiedAt: verifiedTimestamp,
          },
          password: {
            verifiedAt: verifiedTimestamp,
          },
          // No TOTP verification
        },
      });

      vi.mocked(zitadelModule.listAuthenticationMethodTypes).mockResolvedValue({
        authMethodTypes: [AuthenticationMethodType.PASSWORD, AuthenticationMethodType.TOTP],
      } as any);

      vi.mocked(zitadelModule.getLoginSettings).mockResolvedValue({
        forceMfa: true,
        forceMfaLocalOnly: false,
      } as any);

      vi.mocked(verifyHelperModule.shouldEnforceMFA).mockReturnValue(true);

      const result = await isSessionValid({ serviceConfig: { baseUrl: mockServiceUrl }, session });

      expect(result).toBe(false);
      expect(consoleSpy).toHaveBeenCalledWith("[Session] MFA is required but not valid");
      consoleSpy.mockRestore();
    });

    test("should return true when OTP Email is configured and verified with MFA required", async () => {
      const verifiedTimestamp = createMockTimestamp();
      const session = createMockSession({
        factors: {
          user: {
            id: mockUserId,
            organizationId: mockOrganizationId,
            loginName: "test@example.com",
            displayName: "Test User",
            verifiedAt: verifiedTimestamp,
          },
          password: {
            verifiedAt: verifiedTimestamp,
          },
          otpEmail: {
            verifiedAt: verifiedTimestamp,
          },
        },
      });

      vi.mocked(zitadelModule.listAuthenticationMethodTypes).mockResolvedValue({
        authMethodTypes: [AuthenticationMethodType.OTP_EMAIL],
      } as any);

      const result = await isSessionValid({ serviceConfig: { baseUrl: mockServiceUrl }, session });

      expect(result).toBe(true);
    });

    test("should return true when U2F is configured and verified", async () => {
      const verifiedTimestamp = createMockTimestamp();
      const session = createMockSession({
        factors: {
          user: {
            id: mockUserId,
            organizationId: mockOrganizationId,
            loginName: "test@example.com",
            displayName: "Test User",
            verifiedAt: verifiedTimestamp,
          },
          password: {
            verifiedAt: verifiedTimestamp,
          },
          webAuthN: {
            verifiedAt: verifiedTimestamp,
          },
        },
      });

      vi.mocked(zitadelModule.listAuthenticationMethodTypes).mockResolvedValue({
        authMethodTypes: [AuthenticationMethodType.U2F],
      } as any);

      const result = await isSessionValid({ serviceConfig: { baseUrl: mockServiceUrl }, session });

      expect(result).toBe(true);
    });

    test("should return true when multiple auth methods are configured and one is verified with MFA required", async () => {
      const verifiedTimestamp = createMockTimestamp();
      const session = createMockSession({
        factors: {
          user: {
            id: mockUserId,
            organizationId: mockOrganizationId,
            loginName: "test@example.com",
            displayName: "Test User",
            verifiedAt: verifiedTimestamp,
          },
          password: {
            verifiedAt: verifiedTimestamp,
          },
          otpEmail: {
            verifiedAt: verifiedTimestamp,
          },
          // TOTP not verified
        },
      });

      vi.mocked(zitadelModule.getLoginSettings).mockResolvedValue({
        forceMfa: true,
        forceMfaLocalOnly: false,
      } as any);

      vi.mocked(zitadelModule.listAuthenticationMethodTypes).mockResolvedValue({
        authMethodTypes: [AuthenticationMethodType.TOTP, AuthenticationMethodType.OTP_EMAIL],
      } as any);

      const result = await isSessionValid({ serviceConfig: { baseUrl: mockServiceUrl }, session });

      expect(result).toBe(true);
    });

    test("should return true when session has only password and MFA is not required by policy", async () => {
      const verifiedTimestamp = createMockTimestamp();
      const session = createMockSession({
        factors: {
          user: {
            id: mockUserId,
            organizationId: mockOrganizationId,
            loginName: "test@example.com",
            displayName: "Test User",
            verifiedAt: verifiedTimestamp,
          },
          password: {
            verifiedAt: verifiedTimestamp,
          },
          // No MFA factors verified
        },
      });

      vi.mocked(zitadelModule.getLoginSettings).mockResolvedValue({
        forceMfa: false,
        forceMfaLocalOnly: false,
      } as any);

      vi.mocked(verifyHelperModule.shouldEnforceMFA).mockReturnValue(false);

      // User has no MFA methods configured
      vi.mocked(zitadelModule.listAuthenticationMethodTypes).mockResolvedValue({
        authMethodTypes: [AuthenticationMethodType.PASSWORD],
      } as any);

      const result = await isSessionValid({ serviceConfig: { baseUrl: mockServiceUrl }, session });

      expect(result).toBe(true);
    });

    test("should return false when user has PASSWORD and TOTP configured but only password verified and MFA not required by policy", async () => {
      // User has TOTP configured as an MFA method.
      // Even though MFA is not required by policy, the user's configured MFA
      // factor must be verified because they have it set up.

      const consoleSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      const verifiedTimestamp = createMockTimestamp();
      const session = createMockSession({
        factors: {
          user: {
            id: mockUserId,
            organizationId: mockOrganizationId,
            loginName: "test@example.com",
            displayName: "Test User",
            verifiedAt: verifiedTimestamp,
          },
          password: {
            verifiedAt: verifiedTimestamp,
          },
          // TOTP is configured but NOT verified
        },
      });

      vi.mocked(zitadelModule.getLoginSettings).mockResolvedValue({
        forceMfa: false,
        forceMfaLocalOnly: false,
      } as any);

      vi.mocked(verifyHelperModule.shouldEnforceMFA).mockReturnValue(false);

      // User has TOTP configured
      vi.mocked(zitadelModule.listAuthenticationMethodTypes).mockResolvedValue({
        authMethodTypes: [AuthenticationMethodType.PASSWORD, AuthenticationMethodType.TOTP],
      } as any);

      const result = await isSessionValid({ serviceConfig: { baseUrl: mockServiceUrl }, session });

      expect(result).toBe(false);
      expect(consoleSpy).toHaveBeenCalledWith("[Session] MFA is required but not valid");
      consoleSpy.mockRestore();
    });

    test("should return false when user has PASSWORD and TOTP configured but only password verified and MFA IS required", async () => {
      // This is the counterpart test to ensure MFA is still enforced when required

      const consoleSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      const verifiedTimestamp = createMockTimestamp();
      const session = createMockSession({
        factors: {
          user: {
            id: mockUserId,
            organizationId: mockOrganizationId,
            loginName: "test@example.com",
            displayName: "Test User",
            verifiedAt: verifiedTimestamp,
          },
          password: {
            verifiedAt: verifiedTimestamp,
          },
          // TOTP is configured but NOT verified
          // totp: undefined (no verifiedAt)
        },
      });

      vi.mocked(zitadelModule.getLoginSettings).mockResolvedValue({
        forceMfa: true,
        forceMfaLocalOnly: false,
      } as any);

      vi.mocked(zitadelModule.listAuthenticationMethodTypes).mockResolvedValue({
        authMethodTypes: [AuthenticationMethodType.TOTP],
      } as any);

      vi.mocked(verifyHelperModule.shouldEnforceMFA).mockReturnValue(true);

      const result = await isSessionValid({ serviceConfig: { baseUrl: mockServiceUrl }, session });

      expect(result).toBe(false);
      expect(consoleSpy).toHaveBeenCalledWith("[Session] MFA is required but not valid");
      consoleSpy.mockRestore();
    });

    test("REGRESSION TEST: user with only PASSWORD factor should be valid when MFA not required", async () => {
      // User has only PASSWORD configured, no MFA methods at all.
      // Session should be valid since no MFA factors need verification.

      const verifiedTimestamp = createMockTimestamp();
      const session = createMockSession({
        factors: {
          user: {
            id: mockUserId,
            organizationId: mockOrganizationId,
            loginName: "test@example.com",
            displayName: "Test User",
            verifiedAt: verifiedTimestamp,
          },
          password: {
            verifiedAt: verifiedTimestamp,
          },
          // Explicitly no MFA factors at all
          totp: undefined,
          otpEmail: undefined,
          otpSms: undefined,
          webAuthN: undefined,
          intent: undefined,
        },
      });

      vi.mocked(zitadelModule.getLoginSettings).mockResolvedValue({
        forceMfa: false,
        forceMfaLocalOnly: false,
      } as any);

      vi.mocked(verifyHelperModule.shouldEnforceMFA).mockReturnValue(false);

      // User has only PASSWORD, no MFA methods
      vi.mocked(zitadelModule.listAuthenticationMethodTypes).mockResolvedValue({
        authMethodTypes: [AuthenticationMethodType.PASSWORD],
      } as any);

      const result = await isSessionValid({ serviceConfig: { baseUrl: mockServiceUrl }, session });

      // This should be true - user has no MFA methods configured
      expect(result).toBe(true);
    });

    test("should return false when user has TOTP configured but not verified, even if MFA not required by policy", async () => {
      // User has TOTP configured as an MFA method.
      // Even though MFA is not required by policy, the configured MFA
      // factor must be verified.

      const consoleSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      const verifiedTimestamp = createMockTimestamp();
      const session = createMockSession({
        factors: {
          user: {
            id: mockUserId,
            organizationId: mockOrganizationId,
            loginName: "test@example.com",
            displayName: "Test User",
            verifiedAt: verifiedTimestamp,
          },
          password: {
            verifiedAt: verifiedTimestamp,
          },
          // User has TOTP configured but not verified
          totp: undefined,
        },
      });

      // MFA is NOT required by policy
      vi.mocked(zitadelModule.getLoginSettings).mockResolvedValue({
        forceMfa: false,
        forceMfaLocalOnly: false,
      } as any);

      vi.mocked(verifyHelperModule.shouldEnforceMFA).mockReturnValue(false);

      // User has TOTP configured
      vi.mocked(zitadelModule.listAuthenticationMethodTypes).mockResolvedValue({
        authMethodTypes: [AuthenticationMethodType.PASSWORD, AuthenticationMethodType.TOTP],
      } as any);

      const result = await isSessionValid({ serviceConfig: { baseUrl: mockServiceUrl }, session });

      // With the new logic, MFA must be verified if user has MFA methods
      expect(result).toBe(false);
      expect(consoleSpy).toHaveBeenCalledWith("[Session] MFA is required but not valid");
      consoleSpy.mockRestore();
    });

    test("should return true when user has TOTP configured and verified, even if MFA not required by policy", async () => {
      // User has TOTP configured as an MFA method and it is verified on the session.
      // Even though MFA is not required by policy, the configured MFA factor
      // is verified so the session should be valid.

      const verifiedTimestamp = createMockTimestamp();
      const session = createMockSession({
        factors: {
          user: {
            id: mockUserId,
            organizationId: mockOrganizationId,
            loginName: "test@example.com",
            displayName: "Test User",
            verifiedAt: verifiedTimestamp,
          },
          password: {
            verifiedAt: verifiedTimestamp,
          },
          totp: {
            verifiedAt: verifiedTimestamp,
          },
        },
      });

      // MFA is NOT required by policy
      vi.mocked(zitadelModule.getLoginSettings).mockResolvedValue({
        forceMfa: false,
        forceMfaLocalOnly: false,
      } as any);

      vi.mocked(verifyHelperModule.shouldEnforceMFA).mockReturnValue(false);

      // User has TOTP configured
      vi.mocked(zitadelModule.listAuthenticationMethodTypes).mockResolvedValue({
        authMethodTypes: [AuthenticationMethodType.PASSWORD, AuthenticationMethodType.TOTP],
      } as any);

      const result = await isSessionValid({ serviceConfig: { baseUrl: mockServiceUrl }, session });

      expect(result).toBe(true);
    });
  });

  describe("MFA validation with login settings (no configured auth methods)", () => {
    test("should return true when MFA is not forced and no auth methods configured", async () => {
      const verifiedTimestamp = createMockTimestamp();
      const session = createMockSession({
        factors: {
          user: {
            id: mockUserId,
            organizationId: mockOrganizationId,
            loginName: "test@example.com",
            displayName: "Test User",
            verifiedAt: verifiedTimestamp,
          },
          password: {
            verifiedAt: verifiedTimestamp,
          },
        },
      });

      vi.mocked(zitadelModule.listAuthenticationMethodTypes).mockResolvedValue({
        authMethodTypes: [],
      } as any);

      vi.mocked(zitadelModule.getLoginSettings).mockResolvedValue({
        forceMfa: false,
        forceMfaLocalOnly: false,
      } as any);

      vi.mocked(verifyHelperModule.shouldEnforceMFA).mockReturnValue(false);

      const result = await isSessionValid({ serviceConfig: { baseUrl: mockServiceUrl }, session });

      expect(result).toBe(true);
    });

    test("should return false when MFA is forced but no factors are verified", async () => {
      const consoleSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      const verifiedTimestamp = createMockTimestamp();
      const session = createMockSession({
        factors: {
          user: {
            id: mockUserId,
            organizationId: mockOrganizationId,
            loginName: "test@example.com",
            displayName: "Test User",
            verifiedAt: verifiedTimestamp,
          },
          password: {
            verifiedAt: verifiedTimestamp,
          },
          // No MFA factors verified
        },
      });

      vi.mocked(zitadelModule.listAuthenticationMethodTypes).mockResolvedValue({
        authMethodTypes: [],
      } as any);

      vi.mocked(zitadelModule.getLoginSettings).mockResolvedValue({
        forceMfa: true,
        forceMfaLocalOnly: false,
      } as any);

      vi.mocked(verifyHelperModule.shouldEnforceMFA).mockReturnValue(true);

      const result = await isSessionValid({ serviceConfig: { baseUrl: mockServiceUrl }, session });

      expect(result).toBe(false);
      expect(consoleSpy).toHaveBeenCalledWith("[Session] MFA is required but not valid");
      consoleSpy.mockRestore();
    });

    test("should return true when MFA is forced and TOTP is verified", async () => {
      const verifiedTimestamp = createMockTimestamp();
      const session = createMockSession({
        factors: {
          user: {
            id: mockUserId,
            organizationId: mockOrganizationId,
            loginName: "test@example.com",
            displayName: "Test User",
            verifiedAt: verifiedTimestamp,
          },
          password: {
            verifiedAt: verifiedTimestamp,
          },
          totp: {
            verifiedAt: verifiedTimestamp,
          },
        },
      });

      vi.mocked(zitadelModule.listAuthenticationMethodTypes).mockResolvedValue({
        authMethodTypes: [],
      } as any);

      vi.mocked(zitadelModule.getLoginSettings).mockResolvedValue({
        forceMfa: true,
        forceMfaLocalOnly: false,
      } as any);

      const result = await isSessionValid({ serviceConfig: { baseUrl: mockServiceUrl }, session });

      expect(result).toBe(true);
    });

    test("should return true when forceMfaLocalOnly is enabled and WebAuthn is verified", async () => {
      const verifiedTimestamp = createMockTimestamp();
      const session = createMockSession({
        factors: {
          user: {
            id: mockUserId,
            organizationId: mockOrganizationId,
            loginName: "test@example.com",
            displayName: "Test User",
            verifiedAt: verifiedTimestamp,
          },
          password: {
            verifiedAt: verifiedTimestamp,
          },
          webAuthN: {
            verifiedAt: verifiedTimestamp,
          },
        },
      });

      vi.mocked(zitadelModule.listAuthenticationMethodTypes).mockResolvedValue({
        authMethodTypes: [],
      } as any);

      vi.mocked(zitadelModule.getLoginSettings).mockResolvedValue({
        forceMfa: false,
        forceMfaLocalOnly: true,
      } as any);

      const result = await isSessionValid({ serviceConfig: { baseUrl: mockServiceUrl }, session });

      expect(result).toBe(true);
    });

    test("should return false when forceMfaLocalOnly is enabled for password authentication but MFA not satisfied", async () => {
      const consoleSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      const verifiedTimestamp = createMockTimestamp();
      const session = createMockSession({
        factors: {
          user: {
            id: mockUserId,
            organizationId: mockOrganizationId,
            loginName: "test@example.com",
            displayName: "Test User",
            verifiedAt: verifiedTimestamp,
          },
          password: {
            verifiedAt: verifiedTimestamp,
          },
          // No MFA factors verified
        },
      });

      vi.mocked(zitadelModule.listAuthenticationMethodTypes).mockResolvedValue({
        authMethodTypes: [AuthenticationMethodType.TOTP],
      } as any);

      vi.mocked(zitadelModule.getLoginSettings).mockResolvedValue({
        forceMfa: false,
        forceMfaLocalOnly: true,
      } as any);

      vi.mocked(verifyHelperModule.shouldEnforceMFA).mockReturnValue(true);

      const result = await isSessionValid({ serviceConfig: { baseUrl: mockServiceUrl }, session });

      expect(result).toBe(false);
      expect(zitadelModule.getLoginSettings).toHaveBeenCalledWith({
        serviceConfig: { baseUrl: mockServiceUrl },
        organization: mockOrganizationId,
      });
      expect(zitadelModule.listAuthenticationMethodTypes).toHaveBeenCalledWith({
        serviceConfig: { baseUrl: mockServiceUrl },
        userId: mockUserId,
      });
      consoleSpy.mockRestore();
    });
  });

  describe("email verification", () => {
    test("should return false when EMAIL_VERIFICATION is enabled and email is not verified", async () => {
      process.env.EMAIL_VERIFICATION = "true";
      const consoleSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

      const verifiedTimestamp = createMockTimestamp();
      const session = createMockSession({
        factors: {
          user: {
            id: mockUserId,
            organizationId: mockOrganizationId,
            loginName: "test@example.com",
            displayName: "Test User",
            verifiedAt: verifiedTimestamp,
          },
          password: {
            verifiedAt: verifiedTimestamp,
          },
        },
      });

      vi.mocked(zitadelModule.listAuthenticationMethodTypes).mockResolvedValue({
        authMethodTypes: [],
      } as any);

      vi.mocked(zitadelModule.getLoginSettings).mockResolvedValue({
        forceMfa: false,
        forceMfaLocalOnly: false,
      } as any);

      vi.mocked(verifyHelperModule.shouldEnforceMFA).mockReturnValue(false);

      vi.mocked(zitadelModule.getUserByID).mockResolvedValue({
        user: {
          type: {
            case: "human",
            value: {
              email: {
                email: "test@example.com",
                isVerified: false,
              },
            },
          },
        },
      } as any);

      const result = await isSessionValid({ serviceConfig: { baseUrl: mockServiceUrl }, session });

      expect(result).toBe(false);
      expect(consoleSpy).toHaveBeenCalledWith("[Session] Email is not verified");
      consoleSpy.mockRestore();
    });

    test("should return true when EMAIL_VERIFICATION is enabled and email is verified", async () => {
      process.env.EMAIL_VERIFICATION = "true";

      const verifiedTimestamp = createMockTimestamp();
      const session = createMockSession({
        factors: {
          user: {
            id: mockUserId,
            organizationId: mockOrganizationId,
            loginName: "test@example.com",
            displayName: "Test User",
            verifiedAt: verifiedTimestamp,
          },
          password: {
            verifiedAt: verifiedTimestamp,
          },
        },
      });

      vi.mocked(zitadelModule.listAuthenticationMethodTypes).mockResolvedValue({
        authMethodTypes: [],
      } as any);

      vi.mocked(zitadelModule.getLoginSettings).mockResolvedValue({
        forceMfa: false,
        forceMfaLocalOnly: false,
      } as any);

      vi.mocked(verifyHelperModule.shouldEnforceMFA).mockReturnValue(false);

      vi.mocked(zitadelModule.getUserByID).mockResolvedValue({
        user: {
          type: {
            case: "human",
            value: {
              email: {
                email: "test@example.com",
                isVerified: true,
              },
            },
          },
        },
      } as any);

      const result = await isSessionValid({ serviceConfig: { baseUrl: mockServiceUrl }, session });

      expect(result).toBe(true);
    });

    test("should return true when EMAIL_VERIFICATION is disabled", async () => {
      // EMAIL_VERIFICATION is not set, so it's disabled by default

      const verifiedTimestamp = createMockTimestamp();
      const session = createMockSession({
        factors: {
          user: {
            id: mockUserId,
            organizationId: mockOrganizationId,
            loginName: "test@example.com",
            displayName: "Test User",
            verifiedAt: verifiedTimestamp,
          },
          password: {
            verifiedAt: verifiedTimestamp,
          },
        },
      });

      vi.mocked(zitadelModule.listAuthenticationMethodTypes).mockResolvedValue({
        authMethodTypes: [],
      } as any);

      vi.mocked(zitadelModule.getLoginSettings).mockResolvedValue({
        forceMfa: false,
        forceMfaLocalOnly: false,
      } as any);

      vi.mocked(verifyHelperModule.shouldEnforceMFA).mockReturnValue(false);

      const result = await isSessionValid({ serviceConfig: { baseUrl: mockServiceUrl }, session });

      expect(result).toBe(true);
      // getUserByID is only called once, for the password change check, not for the email verification
      expect(zitadelModule.getUserByID).toHaveBeenCalledTimes(1);
    });
  });

  describe("required password change", () => {
    const passwordSession = () => {
      const verifiedTimestamp = createMockTimestamp();
      return createMockSession({
        factors: {
          user: {
            id: mockUserId,
            organizationId: mockOrganizationId,
            loginName: "test@example.com",
            displayName: "Test User",
            verifiedAt: verifiedTimestamp,
          },
          password: { verifiedAt: verifiedTimestamp },
        },
      });
    };

    beforeEach(() => {
      vi.mocked(zitadelModule.listAuthenticationMethodTypes).mockResolvedValue({ authMethodTypes: [] } as any);
      vi.mocked(zitadelModule.getLoginSettings).mockResolvedValue({ forceMfa: false } as any);
      vi.mocked(verifyHelperModule.shouldEnforceMFA).mockReturnValue(false);
    });

    test("should return false for a password session of a user who must change the password", async () => {
      // otherwise the session would complete a new flow before the change is made
      vi.mocked(zitadelModule.getUserByID).mockResolvedValueOnce({
        user: { type: { case: "human", value: { passwordChangeRequired: true } } },
      } as any);

      const result = await isSessionValid({ serviceConfig: { baseUrl: mockServiceUrl }, session: passwordSession() });

      expect(result).toBe(false);
    });

    test("should load the user only once for the change check and the email verification", async () => {
      vi.stubEnv("EMAIL_VERIFICATION", "true");
      const user = {
        userId: mockUserId,
        type: { case: "human", value: { passwordChangeRequired: false, email: { isVerified: true } } },
      } as any;
      vi.mocked(zitadelModule.getUserByID).mockClear();
      vi.mocked(zitadelModule.getUserByID).mockResolvedValueOnce({ user } as any);

      expect(await isSessionValid({ serviceConfig: { baseUrl: mockServiceUrl }, session: passwordSession() })).toBe(true);
      expect(zitadelModule.getUserByID).toHaveBeenCalledTimes(1);
      vi.unstubAllEnvs();
    });

    describe("getSessionValidity", () => {
      const hour = 60 * 60;
      const totpSession = (totpAgeSeconds: number) => {
        const session = passwordSession();
        session.factors.totp = {
          verifiedAt: { seconds: BigInt(Math.floor(Date.now() / 1000) - totpAgeSeconds), nanos: 0 },
        };
        return session;
      };

      beforeEach(() => {
        vi.mocked(timestampDate).mockImplementation((ts: any) => new Date(Number(ts.seconds) * 1000));
        vi.mocked(zitadelModule.listAuthenticationMethodTypes).mockResolvedValue({
          authMethodTypes: [AuthenticationMethodType.PASSWORD, AuthenticationMethodType.TOTP],
        } as any);
        vi.mocked(zitadelModule.getUserByID).mockResolvedValueOnce({
          user: { userId: mockUserId, type: { case: "human", value: { passwordChangeRequired: true } } },
        } as any);
      });

      test("asks for the change right away after a recent second factor", async () => {
        const result = await getSessionValidity({ serviceConfig: { baseUrl: mockServiceUrl }, session: totpSession(hour) });

        expect(result).toEqual({ valid: false, passwordChange: true });
      });

      test("asks to sign in again when the second factor is older than its check lifetime", async () => {
        // e.g. a reused session from the account picker: the change action would refuse it
        const result = await getSessionValidity({
          serviceConfig: { baseUrl: mockServiceUrl },
          session: totpSession(25 * hour),
        });

        expect(result).toEqual({ valid: false, passwordChange: false });
      });
    });

    test("should return false when the password change check cannot be made", async () => {
      vi.mocked(zitadelModule.getUserByID).mockRejectedValueOnce(new Error("unavailable"));

      const result = await isSessionValid({ serviceConfig: { baseUrl: mockServiceUrl }, session: passwordSession() });

      expect(result).toBe(false);
    });
  });

  describe("password change required", () => {
    const humanUser = { passwordChangeRequired: true };
    const expirySettings = { maxAgeDays: BigInt(30) };

    const mockNoMfa = () => {
      vi.mocked(zitadelModule.listAuthenticationMethodTypes).mockResolvedValue({ authMethodTypes: [] } as any);
      vi.mocked(zitadelModule.getLoginSettings).mockResolvedValue({ forceMfa: false, forceMfaLocalOnly: false } as any);
      vi.mocked(verifyHelperModule.shouldEnforceMFA).mockReturnValue(false);
      vi.mocked(zitadelModule.getUserByID).mockResolvedValue({
        user: { type: { case: "human", value: humanUser } },
      } as any);
      vi.mocked(zitadelModule.getPasswordExpirySettings).mockResolvedValue(expirySettings as any);
    };

    const verifiedAt = createMockTimestamp();
    const sessionWithFactors = (factors: Record<string, unknown>) =>
      createMockSession({ factors: { user: createMockSession().factors.user, ...factors } });

    test("should return false when a password session has a pending password change", async () => {
      const consoleSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      const session = createMockSession();
      mockNoMfa();
      vi.mocked(verifyHelperModule.checkPasswordChangeRequired).mockReturnValue({ redirect: "/password/change?" });

      const result = await isSessionValid({ serviceConfig: { baseUrl: mockServiceUrl }, session });

      expect(result).toBe(false);
      // The check runs on the user's own data and the expiry policy of the user's organization.
      expect(zitadelModule.getPasswordExpirySettings).toHaveBeenCalledWith(
        expect.objectContaining({ orgId: mockOrganizationId }),
      );
      consoleSpy.mockRestore();
    });

    test("should return true when a password session has no pending password change", async () => {
      const session = createMockSession();
      mockNoMfa();
      vi.mocked(zitadelModule.getUserByID).mockResolvedValue({
        user: { type: { case: "human", value: { passwordChangeRequired: false } } },
      } as any);

      const result = await isSessionValid({ serviceConfig: { baseUrl: mockServiceUrl }, session });

      expect(result).toBe(true);
    });

    test("should return false when a session with a password and an IDP factor has a pending password change", async () => {
      const consoleSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      const session = sessionWithFactors({ password: { verifiedAt }, intent: { verifiedAt } });
      mockNoMfa();
      vi.mocked(verifyHelperModule.checkPasswordChangeRequired).mockReturnValue({ redirect: "/password/change?" });

      const result = await isSessionValid({ serviceConfig: { baseUrl: mockServiceUrl }, session });

      expect(result).toBe(false);
      consoleSpy.mockRestore();
    });

    // The user verification flag of a WebAuthN check is set by the authenticator, also for a U2F
    // second factor (e.g. Touch ID or Windows Hello), so it does not prove a passkey sign-in.
    test.each([true, false])(
      "should return false when a session with a password and a U2F check (userVerified: %s) has a pending password change",
      async (userVerified) => {
        const consoleSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
        const session = sessionWithFactors({
          password: { verifiedAt },
          webAuthN: { verifiedAt, userVerified },
        });
        mockNoMfa();
        vi.mocked(zitadelModule.listAuthenticationMethodTypes).mockResolvedValue({
          authMethodTypes: [AuthenticationMethodType.PASSWORD, AuthenticationMethodType.U2F],
        } as any);
        vi.mocked(verifyHelperModule.checkPasswordChangeRequired).mockReturnValue({ redirect: "/password/change?" });

        const result = await isSessionValid({ serviceConfig: { baseUrl: mockServiceUrl }, session });

        expect(result).toBe(false);
        consoleSpy.mockRestore();
      },
    );

    // A password change removes the password check from the user's sessions. After an admin forces
    // a change, a session from a sign-in with password and U2F only has its WebAuthN check left.
    test.each([
      ["with", true],
      ["without", false],
    ])(
      "should return false when a session left with a U2F check %s user verification has a forced password change",
      async (_, userVerified) => {
        const consoleSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
        const session = sessionWithFactors({ webAuthN: { verifiedAt, userVerified } });
        mockNoMfa();
        vi.mocked(zitadelModule.listAuthenticationMethodTypes).mockResolvedValue({
          authMethodTypes: [AuthenticationMethodType.PASSWORD, AuthenticationMethodType.U2F],
        } as any);
        vi.mocked(verifyHelperModule.checkPasswordChangeRequired).mockReturnValue({ redirect: "/password/change?" });

        const result = await isSessionValid({ serviceConfig: { baseUrl: mockServiceUrl }, session });

        expect(result).toBe(false);
        expect(consoleSpy).toHaveBeenCalledWith("[Session] Password change is required");
        // Only the change required flag is checked, not the password expiry policy.
        expect(zitadelModule.getPasswordExpirySettings).not.toHaveBeenCalled();
        expect(verifyHelperModule.checkPasswordChangeRequired).toHaveBeenCalledWith(
          undefined,
          session,
          humanUser,
          undefined,
          undefined,
        );
        consoleSpy.mockRestore();
      },
    );

    test("should return false for a passkey session of a user with a passkey and U2F when a change is forced", async () => {
      const consoleSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      const session = sessionWithFactors({ webAuthN: { verifiedAt, userVerified: true } });
      mockNoMfa();
      vi.mocked(zitadelModule.listAuthenticationMethodTypes).mockResolvedValue({
        authMethodTypes: [AuthenticationMethodType.PASSWORD, AuthenticationMethodType.PASSKEY, AuthenticationMethodType.U2F],
      } as any);
      vi.mocked(verifyHelperModule.checkPasswordChangeRequired).mockReturnValue({ redirect: "/password/change?" });

      const result = await isSessionValid({ serviceConfig: { baseUrl: mockServiceUrl }, session });

      expect(result).toBe(false);
      consoleSpy.mockRestore();
    });

    test("should return true for a session left with a U2F check when no change is forced", async () => {
      const session = sessionWithFactors({ webAuthN: { verifiedAt, userVerified: false } });
      mockNoMfa();
      vi.mocked(zitadelModule.listAuthenticationMethodTypes).mockResolvedValue({
        authMethodTypes: [AuthenticationMethodType.PASSWORD, AuthenticationMethodType.U2F],
      } as any);

      const result = await isSessionValid({ serviceConfig: { baseUrl: mockServiceUrl }, session });

      expect(result).toBe(true);
      expect(verifyHelperModule.checkPasswordChangeRequired).toHaveBeenCalled();
    });

    test("should not check for a password change on a passkey session of a user without U2F", async () => {
      const session = sessionWithFactors({ webAuthN: { verifiedAt, userVerified: true } });
      mockNoMfa();
      vi.mocked(zitadelModule.listAuthenticationMethodTypes).mockResolvedValue({
        authMethodTypes: [AuthenticationMethodType.PASSWORD, AuthenticationMethodType.PASSKEY],
      } as any);
      vi.mocked(verifyHelperModule.checkPasswordChangeRequired).mockReturnValue({ redirect: "/password/change?" });

      const result = await isSessionValid({ serviceConfig: { baseUrl: mockServiceUrl }, session });

      expect(result).toBe(true);
      expect(verifyHelperModule.checkPasswordChangeRequired).not.toHaveBeenCalled();
    });

    test.each([
      ["passkey", { webAuthN: { verifiedAt, userVerified: true } }],
      ["IDP", { intent: { verifiedAt } }],
    ])("should not check for a password change on a %s session without a password factor", async (_, factors) => {
      const session = sessionWithFactors(factors);
      mockNoMfa();
      vi.mocked(verifyHelperModule.checkPasswordChangeRequired).mockReturnValue({ redirect: "/password/change?" });

      const result = await isSessionValid({ serviceConfig: { baseUrl: mockServiceUrl }, session });

      expect(result).toBe(true);
      expect(verifyHelperModule.checkPasswordChangeRequired).not.toHaveBeenCalled();
      expect(zitadelModule.getPasswordExpirySettings).not.toHaveBeenCalled();
      expect(zitadelModule.getUserByID).not.toHaveBeenCalled();
    });
  });

  describe("getPendingPasswordChange", () => {
    const serviceConfig = { baseUrl: mockServiceUrl };
    const humanUser = { passwordChangeRequired: true };
    const expirySettings = { maxAgeDays: BigInt(30) };

    test("returns the password change redirect for a session with a verified password", async () => {
      const session = createMockSession();
      vi.mocked(zitadelModule.getUserByID).mockResolvedValue({
        user: { type: { case: "human", value: humanUser } },
      } as any);
      vi.mocked(zitadelModule.getPasswordExpirySettings).mockResolvedValue(expirySettings as any);
      vi.mocked(verifyHelperModule.checkPasswordChangeRequired).mockReturnValue({ redirect: "/password/change?x" });

      const result = await getPendingPasswordChange({ serviceConfig, session, requestId: "oidc_123" });

      expect(result).toEqual({ redirect: "/password/change?x" });
      expect(zitadelModule.getUserByID).toHaveBeenCalledWith({ serviceConfig, userId: mockUserId });
      expect(verifyHelperModule.checkPasswordChangeRequired).toHaveBeenCalledWith(
        expirySettings,
        session,
        humanUser,
        undefined,
        "oidc_123",
      );
    });

    test("does not load the user again when it is passed in", async () => {
      vi.mocked(zitadelModule.getPasswordExpirySettings).mockResolvedValue(expirySettings as any);

      await getPendingPasswordChange({ serviceConfig, session: createMockSession(), humanUser: humanUser as any });

      expect(zitadelModule.getUserByID).not.toHaveBeenCalled();
    });

    const webAuthNSession = () =>
      createMockSession({
        factors: { user: createMockSession().factors.user, webAuthN: { verifiedAt: createMockTimestamp() } },
      });

    test("checks only the change required flag for a WebAuthN session of a user with U2F", async () => {
      const session = webAuthNSession();
      vi.mocked(zitadelModule.listAuthenticationMethodTypes).mockResolvedValue({
        authMethodTypes: [AuthenticationMethodType.PASSWORD, AuthenticationMethodType.U2F],
      } as any);
      vi.mocked(zitadelModule.getUserByID).mockResolvedValue({
        user: { type: { case: "human", value: humanUser } },
      } as any);
      vi.mocked(verifyHelperModule.checkPasswordChangeRequired).mockReturnValue({ redirect: "/password/change?x" });

      const result = await getPendingPasswordChange({ serviceConfig, session, requestId: "oidc_123" });

      expect(result).toEqual({ redirect: "/password/change?x" });
      // The user's methods are loaded when the caller does not pass them.
      expect(zitadelModule.listAuthenticationMethodTypes).toHaveBeenCalledWith({ serviceConfig, userId: mockUserId });
      // No expiry settings: the password expiry policy does not apply to these sessions.
      expect(zitadelModule.getPasswordExpirySettings).not.toHaveBeenCalled();
      expect(verifyHelperModule.checkPasswordChangeRequired).toHaveBeenCalledWith(
        undefined,
        session,
        humanUser,
        undefined,
        "oidc_123",
      );
    });

    test("returns undefined without loading the user for a passkey session of a user without U2F", async () => {
      const result = await getPendingPasswordChange({
        serviceConfig,
        session: webAuthNSession(),
        authMethods: [AuthenticationMethodType.PASSWORD, AuthenticationMethodType.PASSKEY],
      });

      expect(result).toBeUndefined();
      expect(zitadelModule.listAuthenticationMethodTypes).not.toHaveBeenCalled();
      expect(zitadelModule.getPasswordExpirySettings).not.toHaveBeenCalled();
      expect(zitadelModule.getUserByID).not.toHaveBeenCalled();
      expect(verifyHelperModule.checkPasswordChangeRequired).not.toHaveBeenCalled();
    });

    test("returns undefined without an API call for a session with an IDP and a WebAuthN check", async () => {
      const session = createMockSession({
        factors: {
          user: createMockSession().factors.user,
          intent: { verifiedAt: createMockTimestamp() },
          webAuthN: { verifiedAt: createMockTimestamp() },
        },
      });

      const result = await getPendingPasswordChange({ serviceConfig, session });

      expect(result).toBeUndefined();
      expect(zitadelModule.listAuthenticationMethodTypes).not.toHaveBeenCalled();
      expect(zitadelModule.getUserByID).not.toHaveBeenCalled();
    });
  });

  describe("passkey authentication", () => {
    test("should return true when authenticated with passkey (WebAuthn)", async () => {
      const verifiedTimestamp = createMockTimestamp();
      const session = createMockSession({
        factors: {
          user: {
            id: mockUserId,
            organizationId: mockOrganizationId,
            loginName: "test@example.com",
            displayName: "Test User",
            verifiedAt: verifiedTimestamp,
          },
          webAuthN: {
            verifiedAt: verifiedTimestamp,
          },
          // No password factor
        },
      });

      vi.mocked(zitadelModule.listAuthenticationMethodTypes).mockResolvedValue({
        authMethodTypes: [],
      } as any);

      vi.mocked(zitadelModule.getLoginSettings).mockResolvedValue({
        forceMfa: false,
        forceMfaLocalOnly: false,
      } as any);

      const result = await isSessionValid({ serviceConfig: { baseUrl: mockServiceUrl }, session });

      expect(result).toBe(true);
    });

    test("should return true when authenticated with user-verified passkey even if TOTP is configured but not verified", async () => {
      // Regression: a user with passkey + password + TOTP got stuck in a redirect loop on
      // /passkey — the flow never prompts for TOTP after a passkey login (checkMFAFactors
      // escapes), but isSessionValid deemed the session invalid because the configured
      // TOTP factor was not verified. A user-verified passkey is inherently multi-factor.
      const verifiedTimestamp = createMockTimestamp();
      const session = createMockSession({
        factors: {
          user: {
            id: mockUserId,
            organizationId: mockOrganizationId,
            loginName: "test@example.com",
            displayName: "Test User",
            verifiedAt: verifiedTimestamp,
          },
          webAuthN: {
            verifiedAt: verifiedTimestamp,
            userVerified: true,
          },
          // No password factor, TOTP configured but not verified in this session
        },
      });

      vi.mocked(zitadelModule.listAuthenticationMethodTypes).mockResolvedValue({
        authMethodTypes: [
          AuthenticationMethodType.PASSWORD,
          AuthenticationMethodType.PASSKEY,
          AuthenticationMethodType.TOTP,
        ],
      } as any);

      vi.mocked(zitadelModule.getLoginSettings).mockResolvedValue({
        forceMfa: false,
        forceMfaLocalOnly: false,
      } as any);

      vi.mocked(verifyHelperModule.shouldEnforceMFA).mockReturnValue(false);

      const result = await isSessionValid({ serviceConfig: { baseUrl: mockServiceUrl }, session });

      expect(result).toBe(true);
    });

    test("should return false when WebAuthn was presence-only (no userVerified) and configured TOTP is not verified", async () => {
      // A presence-only WebAuthn assertion (U2F-style, userVerified=false) is not a passkey
      // login and must not bypass the configured-MFA requirement.
      const consoleSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      const verifiedTimestamp = createMockTimestamp();
      const session = createMockSession({
        factors: {
          user: {
            id: mockUserId,
            organizationId: mockOrganizationId,
            loginName: "test@example.com",
            displayName: "Test User",
            verifiedAt: verifiedTimestamp,
          },
          password: {
            verifiedAt: verifiedTimestamp,
          },
          webAuthN: {
            verifiedAt: verifiedTimestamp,
            userVerified: false,
          },
          // TOTP configured but not verified in this session
        },
      });

      vi.mocked(zitadelModule.listAuthenticationMethodTypes).mockResolvedValue({
        authMethodTypes: [AuthenticationMethodType.PASSWORD, AuthenticationMethodType.TOTP],
      } as any);

      vi.mocked(zitadelModule.getLoginSettings).mockResolvedValue({
        forceMfa: true,
        forceMfaLocalOnly: false,
      } as any);

      vi.mocked(verifyHelperModule.shouldEnforceMFA).mockReturnValue(true);

      const result = await isSessionValid({ serviceConfig: { baseUrl: mockServiceUrl }, session });

      expect(result).toBe(false);
      expect(consoleSpy).toHaveBeenCalledWith("[Session] MFA is required but not valid");
      consoleSpy.mockRestore();
    });
  });

  describe("IDP authentication", () => {
    test("should return true when authenticated with IDP intent and no MFA required", async () => {
      const verifiedTimestamp = createMockTimestamp();
      const session = createMockSession({
        factors: {
          user: {
            id: mockUserId,
            organizationId: mockOrganizationId,
            loginName: "test@example.com",
            displayName: "Test User",
            verifiedAt: verifiedTimestamp,
          },
          intent: {
            verifiedAt: verifiedTimestamp,
          },
          // No password factor
        },
      });

      vi.mocked(verifyHelperModule.shouldEnforceMFA).mockReturnValue(false);

      vi.mocked(zitadelModule.getLoginSettings).mockResolvedValue({
        forceMfa: false,
        forceMfaLocalOnly: false,
      } as any);

      vi.mocked(zitadelModule.listAuthenticationMethodTypes).mockResolvedValue({
        authMethodTypes: [],
      } as any);

      const result = await isSessionValid({ serviceConfig: { baseUrl: mockServiceUrl }, session });

      expect(result).toBe(true);
      expect(verifyHelperModule.shouldEnforceMFA).toHaveBeenCalledWith(session, expect.any(Object));
      expect(zitadelModule.getLoginSettings).toHaveBeenCalledWith({
        serviceConfig: { baseUrl: mockServiceUrl },
        organization: mockOrganizationId,
      });
    });

    test("should return false when authenticated with IDP intent but MFA required and not satisfied", async () => {
      const verifiedTimestamp = createMockTimestamp();
      const session = createMockSession({
        factors: {
          user: {
            id: mockUserId,
            organizationId: mockOrganizationId,
            loginName: "test@example.com",
            displayName: "Test User",
            verifiedAt: verifiedTimestamp,
          },
          intent: {
            verifiedAt: verifiedTimestamp,
          },
          // No password factor, no MFA factors verified
        },
      });

      // shouldEnforceMFA returns true (MFA is required for this session)
      vi.mocked(verifyHelperModule.shouldEnforceMFA).mockReturnValue(true);

      vi.mocked(zitadelModule.getLoginSettings).mockResolvedValue({
        forceMfa: true,
        forceMfaLocalOnly: false,
      } as any);

      // User has MFA methods configured but none verified
      vi.mocked(zitadelModule.listAuthenticationMethodTypes).mockResolvedValue({
        authMethodTypes: [AuthenticationMethodType.TOTP, AuthenticationMethodType.OTP_EMAIL],
      } as any);

      const result = await isSessionValid({ serviceConfig: { baseUrl: mockServiceUrl }, session });

      expect(result).toBe(false);
      expect(verifyHelperModule.shouldEnforceMFA).toHaveBeenCalledWith(session, expect.any(Object));
      expect(zitadelModule.getLoginSettings).toHaveBeenCalledWith({
        serviceConfig: { baseUrl: mockServiceUrl },
        organization: mockOrganizationId,
      });
      expect(zitadelModule.listAuthenticationMethodTypes).toHaveBeenCalledWith({
        serviceConfig: { baseUrl: mockServiceUrl },
        userId: mockUserId,
      });
    });

    test("should return false when authenticated with IDP intent and forceMfaLocalOnly but user has unverified MFA methods", async () => {
      const consoleSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      const verifiedTimestamp = createMockTimestamp();
      const session = createMockSession({
        factors: {
          user: {
            id: mockUserId,
            organizationId: mockOrganizationId,
            loginName: "test@example.com",
            displayName: "Test User",
            verifiedAt: verifiedTimestamp,
          },
          intent: {
            verifiedAt: verifiedTimestamp,
          },
          // No password factor, no MFA factors verified
        },
      });

      // shouldEnforceMFA returns false (IDP bypasses forceMfaLocalOnly)
      vi.mocked(verifyHelperModule.shouldEnforceMFA).mockReturnValue(false);

      vi.mocked(zitadelModule.getLoginSettings).mockResolvedValue({
        forceMfa: false,
        forceMfaLocalOnly: true,
      } as any);

      // User has MFA methods configured but none verified
      vi.mocked(zitadelModule.listAuthenticationMethodTypes).mockResolvedValue({
        authMethodTypes: [AuthenticationMethodType.TOTP, AuthenticationMethodType.OTP_EMAIL],
      } as any);

      const result = await isSessionValid({ serviceConfig: { baseUrl: mockServiceUrl }, session });

      // MFA methods must be verified regardless of policy
      expect(result).toBe(false);
      expect(verifyHelperModule.shouldEnforceMFA).toHaveBeenCalledWith(session, expect.any(Object));
      expect(zitadelModule.getLoginSettings).toHaveBeenCalledWith({
        serviceConfig: { baseUrl: mockServiceUrl },
        organization: mockOrganizationId,
      });
      // listAuthenticationMethodTypes is always called now
      expect(zitadelModule.listAuthenticationMethodTypes).toHaveBeenCalled();
      expect(consoleSpy).toHaveBeenCalledWith("[Session] MFA is required but not valid");
      consoleSpy.mockRestore();
    });

    test("should return true when authenticated with IDP intent and MFA required and satisfied", async () => {
      const verifiedTimestamp = createMockTimestamp();
      const session = createMockSession({
        factors: {
          user: {
            id: mockUserId,
            organizationId: mockOrganizationId,
            loginName: "test@example.com",
            displayName: "Test User",
            verifiedAt: verifiedTimestamp,
          },
          intent: {
            verifiedAt: verifiedTimestamp,
          },
          totp: {
            verifiedAt: verifiedTimestamp,
          },
        },
      });

      // Organization enforces MFA
      vi.mocked(zitadelModule.getLoginSettings).mockResolvedValue({
        forceMfa: true,
        forceMfaLocalOnly: false,
      } as any);

      // User has TOTP configured and verified
      vi.mocked(zitadelModule.listAuthenticationMethodTypes).mockResolvedValue({
        authMethodTypes: [AuthenticationMethodType.TOTP],
      } as any);

      const result = await isSessionValid({ serviceConfig: { baseUrl: mockServiceUrl }, session });

      expect(result).toBe(true);
    });
  });

  describe("passkey authentication", () => {
    test("should return false when authenticated with passkey but user has unverified MFA methods", async () => {
      const consoleSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      const verifiedTimestamp = createMockTimestamp();
      const session = createMockSession({
        factors: {
          user: {
            id: mockUserId,
            organizationId: mockOrganizationId,
            loginName: "test@example.com",
            displayName: "Test User",
            verifiedAt: verifiedTimestamp,
          },
          webAuthN: {
            verifiedAt: verifiedTimestamp,
          },
          // No password factor, no additional MFA factors verified
        },
      });

      // shouldEnforceMFA returns false (passkey satisfies MFA requirements)
      vi.mocked(verifyHelperModule.shouldEnforceMFA).mockReturnValue(false);

      vi.mocked(zitadelModule.getLoginSettings).mockResolvedValue({
        forceMfa: true,
        forceMfaLocalOnly: false,
      } as any);

      // User has TOTP configured but not verified
      vi.mocked(zitadelModule.listAuthenticationMethodTypes).mockResolvedValue({
        authMethodTypes: [AuthenticationMethodType.TOTP],
      } as any);

      const result = await isSessionValid({ serviceConfig: { baseUrl: mockServiceUrl }, session });

      // MFA methods must be verified regardless of policy or passkey
      expect(result).toBe(false);
      expect(verifyHelperModule.shouldEnforceMFA).toHaveBeenCalledWith(session, expect.any(Object));
      expect(zitadelModule.getLoginSettings).toHaveBeenCalledWith({
        serviceConfig: { baseUrl: mockServiceUrl },
        organization: mockOrganizationId,
      });
      // listAuthenticationMethodTypes is always called now
      expect(zitadelModule.listAuthenticationMethodTypes).toHaveBeenCalled();
      expect(consoleSpy).toHaveBeenCalledWith("[Session] MFA is required but not valid");
      consoleSpy.mockRestore();
    });
  });

  describe("edge cases", () => {
    test("should handle session without expiration date", async () => {
      const verifiedTimestamp = createMockTimestamp();
      const session = createMockSession({
        expirationDate: undefined, // No expiration date
        factors: {
          user: {
            id: mockUserId,
            organizationId: mockOrganizationId,
            loginName: "test@example.com",
            displayName: "Test User",
            verifiedAt: verifiedTimestamp,
          },
          password: {
            verifiedAt: verifiedTimestamp,
          },
        },
      });

      vi.mocked(zitadelModule.listAuthenticationMethodTypes).mockResolvedValue({
        authMethodTypes: [],
      } as any);

      vi.mocked(zitadelModule.getLoginSettings).mockResolvedValue({
        forceMfa: false,
        forceMfaLocalOnly: false,
      } as any);

      const result = await isSessionValid({ serviceConfig: { baseUrl: mockServiceUrl }, session });

      expect(result).toBe(true);
    });

    test("should handle session with null expirationDate", async () => {
      const verifiedTimestamp = createMockTimestamp();
      const session = createMockSession({
        expirationDate: null,
        factors: {
          user: {
            id: mockUserId,
            organizationId: mockOrganizationId,
            loginName: "test@example.com",
            displayName: "Test User",
            verifiedAt: verifiedTimestamp,
          },
          password: {
            verifiedAt: verifiedTimestamp,
          },
        },
      });

      vi.mocked(zitadelModule.listAuthenticationMethodTypes).mockResolvedValue({
        authMethodTypes: [],
      } as any);

      vi.mocked(zitadelModule.getLoginSettings).mockResolvedValue({
        forceMfa: false,
        forceMfaLocalOnly: false,
      } as any);

      const result = await isSessionValid({ serviceConfig: { baseUrl: mockServiceUrl }, session });

      expect(result).toBe(true);
    });

    test("should handle session expiring exactly now", async () => {
      const verifiedTimestamp = createMockTimestamp();
      const consoleSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

      // Create timestamp for current moment (0ms offset)
      const nowTimestamp = createMockTimestamp(0);

      const session = createMockSession({
        expirationDate: nowTimestamp,
        factors: {
          user: {
            id: mockUserId,
            organizationId: mockOrganizationId,
            loginName: "test@example.com",
            displayName: "Test User",
            verifiedAt: verifiedTimestamp,
          },
          password: {
            verifiedAt: verifiedTimestamp,
          },
        },
      });

      vi.mocked(zitadelModule.listAuthenticationMethodTypes).mockResolvedValue({
        authMethodTypes: [],
      } as any);

      const result = await isSessionValid({ serviceConfig: { baseUrl: mockServiceUrl }, session });

      // Session expiring exactly now should be considered expired
      expect(result).toBe(false);
      expect(consoleSpy).toHaveBeenCalledWith("[Session] Session is expired", expect.any(String));
      consoleSpy.mockRestore();
    });

    test("should handle API errors gracefully when fetching login settings", async () => {
      const verifiedTimestamp = createMockTimestamp();
      const session = createMockSession({
        factors: {
          user: {
            id: mockUserId,
            organizationId: mockOrganizationId,
            loginName: "test@example.com",
            displayName: "Test User",
            verifiedAt: verifiedTimestamp,
          },
          password: {
            verifiedAt: verifiedTimestamp,
          },
        },
      });

      vi.mocked(zitadelModule.listAuthenticationMethodTypes).mockResolvedValue({
        authMethodTypes: [],
      } as any);

      // Simulate API error
      vi.mocked(zitadelModule.getLoginSettings).mockRejectedValue(new Error("API connection failed"));

      // Should throw or handle error appropriately
      await expect(isSessionValid({ serviceUrl: mockServiceUrl, session })).rejects.toThrow();
    });

    test("should handle API errors gracefully when listing auth method types", async () => {
      const verifiedTimestamp = createMockTimestamp();
      const session = createMockSession({
        factors: {
          user: {
            id: mockUserId,
            organizationId: mockOrganizationId,
            loginName: "test@example.com",
            displayName: "Test User",
            verifiedAt: verifiedTimestamp,
          },
          password: {
            verifiedAt: verifiedTimestamp,
          },
        },
      });

      // Simulate API error
      vi.mocked(zitadelModule.listAuthenticationMethodTypes).mockRejectedValue(new Error("API connection failed"));

      // Should throw or handle error appropriately
      await expect(isSessionValid({ serviceUrl: mockServiceUrl, session })).rejects.toThrow();
    });

    test("should handle malformed timestamp in session", async () => {
      const consoleSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      const verifiedTimestamp = createMockTimestamp();
      const session = createMockSession({
        expirationDate: { seconds: "invalid" } as any,
        factors: {
          user: {
            id: mockUserId,
            organizationId: mockOrganizationId,
            loginName: "test@example.com",
            displayName: "Test User",
            verifiedAt: verifiedTimestamp,
          },
          password: {
            verifiedAt: verifiedTimestamp,
          },
        },
      });

      vi.mocked(zitadelModule.listAuthenticationMethodTypes).mockResolvedValue({
        authMethodTypes: [],
      } as any);

      vi.mocked(zitadelModule.getLoginSettings).mockResolvedValue({
        forceMfa: false,
        forceMfaLocalOnly: false,
      } as any);

      // Malformed timestamps are handled gracefully, returning false for invalid sessions
      const result = await isSessionValid({ serviceConfig: { baseUrl: mockServiceUrl }, session });
      expect(result).toBe(false);
      consoleSpy.mockRestore();
    });

    test("should handle session with all MFA factors verified", async () => {
      const verifiedTimestamp = createMockTimestamp();
      const session = createMockSession({
        factors: {
          user: {
            id: mockUserId,
            organizationId: mockOrganizationId,
            loginName: "test@example.com",
            displayName: "Test User",
            verifiedAt: verifiedTimestamp,
          },
          password: {
            verifiedAt: verifiedTimestamp,
          },
          totp: {
            verifiedAt: verifiedTimestamp,
          },
          otpEmail: {
            verifiedAt: verifiedTimestamp,
          },
          otpSms: {
            verifiedAt: verifiedTimestamp,
          },
          webAuthN: {
            verifiedAt: verifiedTimestamp,
          },
        },
      });

      vi.mocked(zitadelModule.listAuthenticationMethodTypes).mockResolvedValue({
        authMethodTypes: [
          AuthenticationMethodType.TOTP,
          AuthenticationMethodType.OTP_EMAIL,
          AuthenticationMethodType.OTP_SMS,
          AuthenticationMethodType.U2F,
        ],
      } as any);

      vi.mocked(zitadelModule.getLoginSettings).mockResolvedValue({
        forceMfa: true,
        forceMfaLocalOnly: false,
      } as any);

      const result = await isSessionValid({ serviceConfig: { baseUrl: mockServiceUrl }, session });

      expect(result).toBe(true);
    });

    test("should handle session with very old verifiedAt timestamps", async () => {
      // Timestamp from 10 years ago
      const oldTimestamp = {
        seconds: BigInt(Math.floor((Date.now() - 10 * 365 * 24 * 60 * 60 * 1000) / 1000)),
      };

      const futureExpiration = createMockTimestamp();

      const session = createMockSession({
        expirationDate: futureExpiration,
        factors: {
          user: {
            id: mockUserId,
            organizationId: mockOrganizationId,
            loginName: "test@example.com",
            displayName: "Test User",
            verifiedAt: oldTimestamp,
          },
          password: {
            verifiedAt: oldTimestamp,
          },
        },
      });

      vi.mocked(zitadelModule.listAuthenticationMethodTypes).mockResolvedValue({
        authMethodTypes: [],
      } as any);

      vi.mocked(zitadelModule.getLoginSettings).mockResolvedValue({
        forceMfa: false,
        forceMfaLocalOnly: false,
      } as any);

      // Old verification timestamps are still valid as long as session hasn't expired
      const result = await isSessionValid({ serviceConfig: { baseUrl: mockServiceUrl }, session });

      expect(result).toBe(true);
    });

    test("should handle session with future verifiedAt timestamps", async () => {
      // Timestamp 1 hour in the future
      const futureTimestamp = createMockTimestamp(3600000);

      const session = createMockSession({
        factors: {
          user: {
            id: mockUserId,
            organizationId: mockOrganizationId,
            loginName: "test@example.com",
            displayName: "Test User",
            verifiedAt: futureTimestamp,
          },
          password: {
            verifiedAt: futureTimestamp,
          },
        },
      });

      vi.mocked(zitadelModule.listAuthenticationMethodTypes).mockResolvedValue({
        authMethodTypes: [],
      } as any);

      vi.mocked(zitadelModule.getLoginSettings).mockResolvedValue({
        forceMfa: false,
        forceMfaLocalOnly: false,
      } as any);

      // Future timestamps should still be considered valid
      const result = await isSessionValid({ serviceConfig: { baseUrl: mockServiceUrl }, session });

      expect(result).toBe(true);
    });

    test("should handle concurrent calls to isSessionValid", async () => {
      const verifiedTimestamp = createMockTimestamp();
      const session = createMockSession({
        factors: {
          user: {
            id: mockUserId,
            organizationId: mockOrganizationId,
            loginName: "test@example.com",
            displayName: "Test User",
            verifiedAt: verifiedTimestamp,
          },
          password: {
            verifiedAt: verifiedTimestamp,
          },
        },
      });

      vi.mocked(zitadelModule.listAuthenticationMethodTypes).mockResolvedValue({
        authMethodTypes: [],
      } as any);

      vi.mocked(zitadelModule.getLoginSettings).mockResolvedValue({
        forceMfa: false,
        forceMfaLocalOnly: false,
      } as any);

      // Make multiple concurrent calls
      const promises = Array(5)
        .fill(null)
        .map(() => isSessionValid({ serviceUrl: mockServiceUrl, session }));

      const results = await Promise.all(promises);

      // All should return same result
      expect(results.every((r) => r === true)).toBe(true);
    });
  });
});

describe("loadMostRecentSession", () => {
  const serviceConfig = { baseUrl: "https://zitadel-abc123.zitadel.cloud" };
  const sessionParams = { loginName: "test@example.com", organization: "test-org-id" };
  const cookie = { id: "session-id", token: "session-token", loginName: "test@example.com", organization: "test-org-id" };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("returns undefined without calling getSession when no cookie is found", async () => {
    vi.mocked(cookiesModule.getMostRecentCookieWithLoginname).mockResolvedValue(undefined as any);

    const result = await loadMostRecentSession({ serviceConfig, sessionParams });

    expect(result).toBeUndefined();
    expect(zitadelModule.getSession).not.toHaveBeenCalled();
    // pages that work without a session use this loader, a missing cookie entry is not worth a warning there
    expect(mockLogger.warn).not.toHaveBeenCalled();
  });

  test("returns the session when getSession succeeds", async () => {
    const session = { id: "session-id", factors: { user: { id: "user-id" } } };
    vi.mocked(cookiesModule.getMostRecentCookieWithLoginname).mockResolvedValue(cookie as any);
    vi.mocked(zitadelModule.getSession).mockResolvedValue({ session } as any);

    const result = await loadMostRecentSession({ serviceConfig, sessionParams });

    expect(result).toBe(session);
    expect(zitadelModule.getSession).toHaveBeenCalledWith({
      serviceConfig,
      sessionId: cookie.id,
      sessionToken: cookie.token,
    });
  });

  test.each([
    ["NotFound", Code.NotFound, "Session does not exist (QUERY-SFeaa)", "LOGIN_SESSION_NOT_FOUND"],
    ["PermissionDenied", Code.PermissionDenied, "Permission denied (QUERY-dsfr3)", "LOGIN_SESSION_TOKEN_REJECTED"],
  ])(
    "returns undefined instead of throwing when getSession rejects with %s (stale cookie)",
    async (name, code, message, logCode) => {
      // The `sessions` cookie can outlive the server-side session (NotFound), or hold a token that
      // no longer matches a session that still exists (PermissionDenied). loadMostRecentSession
      // must treat both the same as no session.
      vi.mocked(cookiesModule.getMostRecentCookieWithLoginname).mockResolvedValue(cookie as any);
      vi.mocked(zitadelModule.getSession).mockRejectedValue(new ConnectError(message, code));

      const result = await loadMostRecentSession({ serviceConfig, sessionParams });

      expect(result).toBeUndefined();
      expect(mockLogger.warn).toHaveBeenCalledWith(
        expect.stringContaining(logCode),
        expect.objectContaining({ code: logCode, source: "load_session", sessionId: "session-id", grpcCode: name }),
      );
    },
  );

  test("re-throws other ConnectErrors (real failures must propagate)", async () => {
    const unavailable = new ConnectError("backend unavailable", Code.Unavailable);
    vi.mocked(cookiesModule.getMostRecentCookieWithLoginname).mockResolvedValue(cookie as any);
    vi.mocked(zitadelModule.getSession).mockRejectedValue(unavailable);

    await expect(loadMostRecentSession({ serviceConfig, sessionParams })).rejects.toBe(unavailable);
    expect(mockLogger.warn).not.toHaveBeenCalled();
  });

  test("re-throws non-ConnectError rejections (only coded NotFound or PermissionDenied is treated as no session)", async () => {
    // Anything that is not a ConnectError (e.g. an unexpected runtime error) must not be
    // mistaken for a stale cookie and must propagate.
    const unexpected = new Error("boom");
    vi.mocked(cookiesModule.getMostRecentCookieWithLoginname).mockResolvedValue(cookie as any);
    vi.mocked(zitadelModule.getSession).mockRejectedValue(unexpected);

    await expect(loadMostRecentSession({ serviceConfig, sessionParams })).rejects.toBe(unexpected);
    expect(mockLogger.warn).not.toHaveBeenCalled();
  });
});

describe("loadSessionById", () => {
  const serviceConfig = { baseUrl: "https://zitadel-abc123.zitadel.cloud" };
  const cookie = { id: "session-id", token: "session-token", loginName: "test@example.com", organization: "test-org-id" };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(cookiesModule.getSessionCookieById).mockResolvedValue(cookie as any);
  });

  test.each([
    ["NotFound", Code.NotFound, "Session does not exist", "LOGIN_SESSION_NOT_FOUND"],
    ["PermissionDenied", Code.PermissionDenied, "Permission denied (QUERY-dsfr3)", "LOGIN_SESSION_TOKEN_REJECTED"],
  ])("returns undefined when getSession rejects with %s (stale cookie)", async (_name, code, message, logCode) => {
    vi.mocked(zitadelModule.getSession).mockRejectedValue(new ConnectError(message, code));

    await expect(loadSessionById(serviceConfig, "session-id", "test-org-id")).resolves.toBeUndefined();
    expect(mockLogger.warn).toHaveBeenCalledWith(
      expect.stringContaining(logCode),
      expect.objectContaining({ code: logCode, sessionId: "session-id" }),
    );
  });

  test("re-throws other errors", async () => {
    const unavailable = new ConnectError("backend unavailable", Code.Unavailable);
    vi.mocked(zitadelModule.getSession).mockRejectedValue(unavailable);

    await expect(loadSessionById(serviceConfig, "session-id")).rejects.toBe(unavailable);
    expect(mockLogger.warn).not.toHaveBeenCalled();
  });
});

describe("session resolution with reasons", () => {
  const serviceConfig = { baseUrl: "https://zitadel-abc123.zitadel.cloud" };
  const sessionParams = { loginName: "Test@Example.com", organization: "test-org-id" };
  const entry = {
    id: "session-id",
    token: "session-token",
    loginName: "Test@Example.com",
    organization: "test-org-id",
    creationTs: "1700000000000",
    expirationTs: "1900000000000",
    changeTs: "1700000000000",
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(cookiesModule.getMostRecentCookieWithLoginname).mockResolvedValue(undefined as any);
    vi.mocked(cookiesModule.getSessionCookieById).mockResolvedValue(undefined as any);
    vi.mocked(cookiesModule.explainSessionCookieMiss).mockResolvedValue({
      reason: "session_entry_not_found",
      context: { cookieEntries: 1 },
    });
  });

  test("returns the session without logging when it resolves", async () => {
    const session = { id: "session-id", factors: { user: { id: "user-id" } } };
    vi.mocked(cookiesModule.getMostRecentCookieWithLoginname).mockResolvedValue(entry as any);
    vi.mocked(zitadelModule.getSession).mockResolvedValue({ session } as any);

    await expect(resolveMostRecentSession({ serviceConfig, sessionParams }, "otp_page")).resolves.toEqual({ session });
    expect(cookiesModule.explainSessionCookieMiss).not.toHaveBeenCalled();
    expect(mockLogger.warn).not.toHaveBeenCalled();
    expect(mockLogger.error).not.toHaveBeenCalled();
  });

  // why the cookie holds no entry is classified in cookies.ts, with the lookup that found nothing
  test.each([
    ["cookie_missing", "LOGIN_SESSION_COOKIE_MISSING"],
    ["cookie_invalid", "LOGIN_SESSION_COOKIE_INVALID"],
    ["session_entry_not_found", "LOGIN_SESSION_ENTRY_NOT_FOUND"],
  ] as const)("%s: logs the reason of the cookie lookup with its code and context", async (reason, logCode) => {
    vi.mocked(cookiesModule.explainSessionCookieMiss).mockResolvedValue({ reason, context: { cookieEntries: 2 } });

    await expect(resolveMostRecentSession({ serviceConfig, sessionParams }, "otp_page")).resolves.toEqual({ reason });

    expect(cookiesModule.getMostRecentCookieWithLoginname).toHaveBeenCalledWith(sessionParams);
    expect(cookiesModule.explainSessionCookieMiss).toHaveBeenCalledWith({ by: "mostRecent", ...sessionParams });
    expect(zitadelModule.getSession).not.toHaveBeenCalled();
    expect(mockLogger.warn).toHaveBeenCalledTimes(1);
    expect(mockLogger.warn).toHaveBeenCalledWith(expect.stringContaining(logCode), {
      code: logCode,
      reason,
      source: "otp_page",
      cookieEntries: 2,
    });
  });

  test.each([
    ["server_session_not_found", Code.NotFound, "LOGIN_SESSION_NOT_FOUND"],
    ["session_token_rejected", Code.PermissionDenied, "LOGIN_SESSION_TOKEN_REJECTED"],
  ] as const)("%s: the API rejects the cookie entry", async (reason, code, logCode) => {
    vi.mocked(cookiesModule.getMostRecentCookieWithLoginname).mockResolvedValue(entry as any);
    vi.mocked(zitadelModule.getSession).mockRejectedValue(new ConnectError("rejected", code));

    await expect(resolveMostRecentSession({ serviceConfig, sessionParams }, "otp_page")).resolves.toEqual({ reason });
    expect(mockLogger.warn).toHaveBeenCalledWith(
      expect.stringContaining(logCode),
      expect.objectContaining({ code: logCode, reason, source: "otp_page", sessionId: "session-id" }),
    );
  });

  test("server_session_not_found: the API answers without a session", async () => {
    vi.mocked(cookiesModule.getMostRecentCookieWithLoginname).mockResolvedValue(entry as any);
    vi.mocked(zitadelModule.getSession).mockResolvedValue({} as any);

    await expect(resolveMostRecentSession({ serviceConfig, sessionParams }, "otp_page")).resolves.toEqual({
      reason: "server_session_not_found",
    });
  });

  test("session_lookup_failed: any other API failure is returned and logged as an error, not thrown", async () => {
    const unavailable = new ConnectError("backend unavailable", Code.Unavailable);
    vi.mocked(cookiesModule.getMostRecentCookieWithLoginname).mockResolvedValue(entry as any);
    vi.mocked(zitadelModule.getSession).mockRejectedValue(unavailable);

    await expect(resolveMostRecentSession({ serviceConfig, sessionParams }, "otp_page")).resolves.toEqual({
      reason: "session_lookup_failed",
    });
    expect(mockLogger.error).toHaveBeenCalledWith(
      expect.stringContaining("LOGIN_SESSION_LOOKUP_FAILED"),
      expect.objectContaining({ code: "LOGIN_SESSION_LOOKUP_FAILED", grpcCode: "Unavailable", error: unavailable }),
    );
  });

  test("never logs the token of the cookie entry", async () => {
    vi.mocked(cookiesModule.getMostRecentCookieWithLoginname).mockResolvedValue(entry as any);
    vi.mocked(zitadelModule.getSession).mockRejectedValue(new ConnectError("rejected", Code.PermissionDenied));

    await resolveMostRecentSession({ serviceConfig, sessionParams }, "otp_page");

    const logged = JSON.stringify(mockLogger.warn.mock.calls);
    expect(logged).not.toContain(entry.token);
    expect(logged).not.toContain(entry.loginName);
  });

  test("resolveSessionById: explains the miss for the lookup by session id", async () => {
    await expect(resolveSessionById(serviceConfig, "session-id", "test-org-id", "otp_page")).resolves.toEqual({
      reason: "session_entry_not_found",
    });
    expect(cookiesModule.getSessionCookieById).toHaveBeenCalledWith({
      sessionId: "session-id",
      organization: "test-org-id",
    });
    expect(cookiesModule.explainSessionCookieMiss).toHaveBeenCalledWith({
      by: "id",
      sessionId: "session-id",
      organization: "test-org-id",
    });
  });

  test("resolveSessionById: returns the session of the cookie entry", async () => {
    const session = { id: "session-id" };
    vi.mocked(cookiesModule.getSessionCookieById).mockResolvedValue(entry as any);
    vi.mocked(zitadelModule.getSession).mockResolvedValue({ session } as any);

    await expect(resolveSessionById(serviceConfig, "session-id", undefined, "otp_page")).resolves.toEqual({ session });
  });

  test("every reason has a message", () => {
    expect(Object.keys(SESSION_RESOLUTION_MESSAGE_KEYS).sort()).toEqual([
      "cookie_invalid",
      "cookie_missing",
      "server_session_not_found",
      "session_entry_not_found",
      "session_lookup_failed",
      "session_token_rejected",
    ]);
  });
});

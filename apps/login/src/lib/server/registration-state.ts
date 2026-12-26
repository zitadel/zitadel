import "server-only";

import { getBindingIdCookie, getOrSetBindingId, setBrowserCookie } from "@/lib/server/fingerprint";
import {
  deriveSigningKey,
  getPrimarySigningSecret,
  getSessionCookieSecrets,
} from "@/lib/server/session-cookie-signature";
import { createCipheriv, createDecipheriv, randomBytes } from "crypto";
import { cookies } from "next/headers";

export type RegistrationState = {
  email: string;
  firstName: string;
  lastName: string;
  organization: string;
  requestId?: string;
};

type StoredRegistrationState = RegistrationState & {
  bindingId: string;
  expiresAt: number;
};

const COOKIE_NAME = "registrationState";
const VERSION = "v1";
const MAX_AGE_SECONDS = 300;
const MAX_STATE_BYTES = 2400;
const MAX_COOKIE_VALUE_LENGTH = 3500;

const KEY_INFO = "zitadel-login-registration-state-v1";
const ADDITIONAL_DATA = Buffer.from(KEY_INFO);

function encrypt(state: StoredRegistrationState, secret: string): string {
  const iv = randomBytes(12);
  const key = deriveSigningKey(secret, KEY_INFO);

  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(ADDITIONAL_DATA);

  const encrypted = Buffer.concat([
    cipher.update(JSON.stringify(state), "utf8"),
    cipher.final(),
  ]);

  return [
    VERSION,
    iv.toString("base64url"),
    cipher.getAuthTag().toString("base64url"),
    encrypted.toString("base64url"),
  ].join(".");
}

function decodeBase64Url(value: string): Buffer | undefined {
  if (!value || !/^[a-zA-Z0-9_-]+$/.test(value)) {
    return undefined;
  }

  return Buffer.from(value, "base64url");
}

function isStoredRegistrationState(value: unknown): value is StoredRegistrationState {
  if (!value || typeof value !== "object") {
    return false;
  }

  const state = value as Record<string, unknown>;

  return (
    typeof state.email === "string" &&
    !!state.email &&
    typeof state.firstName === "string" &&
    !!state.firstName &&
    typeof state.lastName === "string" &&
    !!state.lastName &&
    typeof state.organization === "string" &&
    !!state.organization &&
    (state.requestId === undefined || typeof state.requestId === "string") &&
    typeof state.bindingId === "string" &&
    !!state.bindingId &&
    typeof state.expiresAt === "number" &&
    Number.isSafeInteger(state.expiresAt)
  );
}

function decrypt(
  value: string,
  bindingId: string,
  now: number = Date.now(),
): RegistrationState | undefined {
  if (value.length > MAX_COOKIE_VALUE_LENGTH) {
    return undefined;
  }

  const parts = value.split(".");

  if (parts.length !== 4 || parts[0] !== VERSION) {
    return undefined;
  }

  const iv = decodeBase64Url(parts[1]);
  const authTag = decodeBase64Url(parts[2]);
  const ciphertext = decodeBase64Url(parts[3]);

  if (!iv || iv.length !== 12 || !authTag || authTag.length !== 16 || !ciphertext) {
    return undefined;
  }

  for (const secret of getSessionCookieSecrets()) {
    try {
      const key = deriveSigningKey(secret, KEY_INFO);
      const decipher = createDecipheriv("aes-256-gcm", key, iv);

      decipher.setAAD(ADDITIONAL_DATA);
      decipher.setAuthTag(authTag);

      const plaintext = Buffer.concat([
        decipher.update(ciphertext),
        decipher.final(),
      ]).toString("utf8");

      const parsed: unknown = JSON.parse(plaintext);

      if (!isStoredRegistrationState(parsed)) {
        return undefined;
      }

      if (
        parsed.bindingId !== bindingId ||
        parsed.expiresAt <= Math.floor(now / 1000)
      ) {
        return undefined;
      }

      const { bindingId: _bindingId, expiresAt: _expiresAt, ...state } = parsed;

      return state;
    } catch {
      // Try the next configured secret, allowing secret rotation.
    }
  }

  return undefined;
}

export async function setRegistrationState(state: RegistrationState): Promise<void> {
  if (
    typeof state?.email !== "string" ||
    !state.email.trim() ||
    state.email.length > 254 ||
    typeof state.firstName !== "string" ||
    !state.firstName.trim() ||
    state.firstName.length > 200 ||
    typeof state.lastName !== "string" ||
    !state.lastName.trim() ||
    state.lastName.length > 200 ||
    typeof state.organization !== "string" ||
    !state.organization.trim() ||
    state.organization.length > 200 ||
    (state.requestId !== undefined &&
      (typeof state.requestId !== "string" || state.requestId.length > 200))
  ) {
    throw new Error("Invalid registration state.");
  }

  const bindingId = await getOrSetBindingId();

  const storedState: StoredRegistrationState = {
    email: state.email,
    firstName: state.firstName,
    lastName: state.lastName,
    organization: state.organization,
    ...(state.requestId !== undefined ? { requestId: state.requestId } : {}),
    bindingId,
    expiresAt: Math.floor(Date.now() / 1000) + MAX_AGE_SECONDS,
  };

  if (Buffer.byteLength(JSON.stringify(storedState), "utf8") > MAX_STATE_BYTES) {
    throw new Error("Registration state exceeds the size limit.");
  }

  const value = encrypt(storedState, getPrimarySigningSecret());

  if (value.length > MAX_COOKIE_VALUE_LENGTH) {
    throw new Error("Encrypted registration state exceeds the cookie size limit.");
  }

  await setBrowserCookie(COOKIE_NAME, value, MAX_AGE_SECONDS);
}

export async function getRegistrationState(): Promise<RegistrationState | undefined> {
  const cookieValue = (await cookies()).get(COOKIE_NAME)?.value;
  const bindingId = (await getBindingIdCookie())?.value;

  if (!cookieValue || !bindingId) {
    return undefined;
  }

  return decrypt(cookieValue, bindingId);
}

export async function deleteRegistrationState(): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.delete(COOKIE_NAME);
}
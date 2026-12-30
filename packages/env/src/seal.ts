import { ViteHubError } from "@vite-hub/runtime";

/** Stored sealed value format: `hex(iv):hex(ciphertext)`. */
export const sealedPayloadPattern: RegExp = /^[a-f0-9]{24}:(?:[a-f0-9]{2}){16,}$/;

/** An imported AES-GCM key. */
export type SealKey = Awaited<ReturnType<typeof crypto.subtle.importKey>>;

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
const hexBytes = Array.from({ length: 256 }, (_, byte) => byte.toString(16).padStart(2, "0"));

function sealError(): ViteHubError {
  return new ViteHubError("SEAL_INVALID", "Invalid sealed value or key.");
}

function hex(value: Uint8Array): string {
  let out = "";
  for (let index = 0; index < value.length; index++) out += hexBytes[value[index]!]!;
  return out;
}

function hexNibble(code: number): number {
  if (code >= 48 && code <= 57) return code - 48;
  if (code >= 97 && code <= 102) return code - 87;
  return -1;
}

function decodeHexSlice(value: string, start: number, end: number): Uint8Array<ArrayBuffer> {
  const length = end - start;
  if (length <= 0 || (length & 1) !== 0) throw sealError();
  const out = new Uint8Array(length >>> 1);
  for (let index = start, offset = 0; index < end; index += 2, offset++) {
    const high = hexNibble(value.charCodeAt(index));
    const low = hexNibble(value.charCodeAt(index + 1));
    if ((high | low) < 0) throw sealError();
    out[offset] = (high << 4) | low;
  }
  return out;
}

/** Imports a 32-byte AES-GCM key for `sealWithKey` and `unsealWithKey`. */
export function importSealKey(key: Uint8Array): Promise<SealKey> {
  if (key.byteLength !== 32) throw sealError();
  return crypto.subtle.importKey("raw", new Uint8Array(key), "AES-GCM", false, [
    "encrypt",
    "decrypt",
  ]);
}

/** Returns a stable public identifier for a raw key: the first 8 bytes of its SHA-256 digest, in hex. */
export async function sealKeyId(key: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new Uint8Array(key));
  return hex(new Uint8Array(digest).slice(0, 8));
}

/**
 * Encrypts `plaintext` with AES-GCM under a key that the caller owns, and binds it to `additionalData`.
 * To seal an app value with a key derived from `VITEHUB_SECRET`, use `seal()` from `@vite-hub/env`.
 */
export async function sealWithKey(
  key: SealKey,
  additionalData: Uint8Array<ArrayBuffer>,
  plaintext: string,
): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData },
    key,
    encoder.encode(plaintext),
  );
  return `${hex(iv)}:${hex(new Uint8Array(encrypted))}`;
}

/** Decrypts a value from `sealWithKey`. Fails when the key or `additionalData` differs. */
export async function unsealWithKey(
  key: SealKey,
  additionalData: Uint8Array<ArrayBuffer>,
  payload: string,
): Promise<string> {
  if (
    typeof payload !== "string" ||
    payload.length < 57 ||
    ((payload.length - 25) & 1) !== 0 ||
    payload.charCodeAt(24) !== 58
  )
    throw sealError();
  const iv = decodeHexSlice(payload, 0, 24);
  const ciphertext = decodeHexSlice(payload, 25, payload.length);
  const value = await crypto.subtle
    .decrypt({ name: "AES-GCM", iv, additionalData }, key, ciphertext)
    .catch(() => {
      throw sealError();
    });
  return decoder.decode(value);
}

import { describe, expect, it } from "vitest";
import { importSealKey, sealKeyId, sealedPayloadPattern, sealWithKey, unsealWithKey } from "../src/seal.ts";

const raw = new Uint8Array(32).fill(3);
const aad = (value: string) => new TextEncoder().encode(value);

function hex(value: Uint8Array): string {
  return Array.from(value, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

describe("sealWithKey", () => {
  it("round-trips a value bound to its additional data", async () => {
    const key = await importSealKey(raw);
    const payload = await sealWithKey(key, aad("a"), "secret-value");
    expect(payload).toMatch(sealedPayloadPattern);
    expect(payload).not.toContain("secret-value");
    expect(await unsealWithKey(key, aad("a"), payload)).toBe("secret-value");
  });

  it.each(["\uFEFFsecret", "\uFEFF", "\uFEFF\uFEFFsecret", "before\uFEFFafter"])("preserves Unicode byte-order marks in %j", async (plaintext) => {
    const key = await importSealKey(raw);
    const payload = await sealWithKey(key, aad("a"), plaintext);
    expect(await unsealWithKey(key, aad("a"), payload)).toBe(plaintext);
  });

  it("rejects a different key, additional data, or a malformed payload", async () => {
    const key = await importSealKey(raw);
    const payload = await sealWithKey(key, aad("a"), "secret-value");
    await expect(unsealWithKey(key, aad("b"), payload)).rejects.toMatchObject({ code: "SEAL_INVALID" });
    const other = await importSealKey(new Uint8Array(32).fill(4));
    await expect(unsealWithKey(other, aad("a"), payload)).rejects.toMatchObject({ code: "SEAL_INVALID" });
    await expect(unsealWithKey(key, aad("a"), "not-sealed")).rejects.toMatchObject({ code: "SEAL_INVALID" });
    expect(() => importSealKey(new Uint8Array(16))).toThrow(expect.objectContaining({ code: "SEAL_INVALID" }));
  });

  it("reads values sealed by the previous inline Env implementation", async () => {
    const iv = new Uint8Array(12).fill(1);
    const cryptoKey = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt"]);
    const encrypted = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: aad(JSON.stringify(["default", "token", "r1"])) },
      cryptoKey,
      new TextEncoder().encode("legacy-value"),
    );
    const legacy = `${hex(iv)}:${hex(new Uint8Array(encrypted))}`;
    const key = await importSealKey(raw);
    expect(await unsealWithKey(key, aad(JSON.stringify(["default", "token", "r1"])), legacy)).toBe("legacy-value");
  });

  it("derives a stable key identifier without exposing the key", async () => {
    const id = await sealKeyId(raw);
    expect(id).toMatch(/^[a-f0-9]{16}$/);
    expect(await sealKeyId(raw)).toBe(id);
    expect(await sealKeyId(new Uint8Array(32).fill(4))).not.toBe(id);
  });

  it.each([
    "",
    `${"A".repeat(24)}:${"a".repeat(32)}`,
    `${"a".repeat(24)}:${"A".repeat(32)}`,
    `${"a".repeat(24)}:${"a".repeat(33)}`,
    `${"a".repeat(24)}:${"a".repeat(30)}`,
    `${"a".repeat(22)}:${"a".repeat(32)}`,
    `${"a".repeat(26)}:${"a".repeat(32)}`,
    `${"a".repeat(24)}:${"a".repeat(16)}:${"a".repeat(16)}`,
    `${"a".repeat(24)}:${"g".repeat(32)}`,
    `${"a".repeat(24)}:${"a".repeat(30)} \n`,
    `${"a".repeat(24)}:${"é".repeat(32)}`,
  ])("rejects malformed hex payload %j with SEAL_INVALID", async (malformed) => {
    const key = await importSealKey(raw);
    await expect(unsealWithKey(key, aad("a"), malformed)).rejects.toMatchObject({ code: "SEAL_INVALID" });
  });
});

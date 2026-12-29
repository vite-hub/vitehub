import { describe, expect, it, vi } from "vitest"

import { createHmac } from "node:crypto"

import { decodeViteHubBase64Key, deriveViteHubSecret, githubHmacSignatureFormat, isViteHubBearerSecretEqual, isViteHubSecretEqual, readViteHubSecret, verifyViteHubHmacSignature, verifyViteHubStripeSignature, viteHubHmacSha256 } from "../src/secret.ts"

describe("request secret comparison", () => {
  it("compares secrets in full and rejects missing values", () => {
    expect(isViteHubSecretEqual("token", "token")).toBe(true)
    expect(isViteHubSecretEqual("tokem", "token")).toBe(false)
    expect(isViteHubSecretEqual("toke", "token")).toBe(false)
    expect(isViteHubSecretEqual("token-", "token")).toBe(false)
    expect(isViteHubSecretEqual("tökén", "tökén")).toBe(true)
    expect(isViteHubSecretEqual(undefined, "token")).toBe(false)
    expect(isViteHubSecretEqual(null, "token")).toBe(false)
    expect(isViteHubSecretEqual("", "")).toBe(false)
    expect(isViteHubSecretEqual("token", undefined)).toBe(false)
  })

  it("compares the token of a Bearer authorization header", () => {
    expect(isViteHubBearerSecretEqual("Bearer token", "token")).toBe(true)
    expect(isViteHubBearerSecretEqual("bearer  token", "token")).toBe(true)
    expect(isViteHubBearerSecretEqual("Bearer tokem", "token")).toBe(false)
    expect(isViteHubBearerSecretEqual("Bearer toke", "token")).toBe(false)
    expect(isViteHubBearerSecretEqual("Bearer token-", "token")).toBe(false)
    expect(isViteHubBearerSecretEqual("Basic token", "token")).toBe(false)
    expect(isViteHubBearerSecretEqual("token", "token")).toBe(false)
    expect(isViteHubBearerSecretEqual("Bearer ", "token")).toBe(false)
    expect(isViteHubBearerSecretEqual(null, "token")).toBe(false)
    expect(isViteHubBearerSecretEqual("Bearer token", undefined)).toBe(false)
  })
})

describe("root secret derivation", () => {
  const root = "r".repeat(44)

  it("matches HKDF-SHA256 with the vitehub salt and the purpose as info", async () => {
    const { hkdfSync } = await import("node:crypto")
    const expected = Buffer.from(hkdfSync("sha256", root, "vitehub", "vitehub:dispatch", 32)).toString("hex")
    await expect(deriveViteHubSecret(root, "vitehub:dispatch")).resolves.toBe(expected)
  })

  it("derives a distinct stable secret for each purpose", async () => {
    const first = await deriveViteHubSecret(root, "a")
    expect(first).toMatch(/^[0-9a-f]{64}$/)
    await expect(deriveViteHubSecret(root, "a")).resolves.toBe(first)
    await expect(deriveViteHubSecret(root, "b")).resolves.not.toBe(first)
  })

  it("rejects a short root and an empty purpose", async () => {
    await expect(deriveViteHubSecret("short", "a")).rejects.toThrow(/at least 32 characters/)
    await expect(deriveViteHubSecret("", "a")).rejects.toThrow(/at least 32 characters/)
    await expect(deriveViteHubSecret(root, "")).rejects.toThrow(/purpose/)
  })

  it("caches derived secrets per root and purpose without delimiter collisions and evicts on rejection or LRU overflow", async () => {
    const { hkdfSync } = await import("node:crypto")
    const importSpy = vi.spyOn(globalThis.crypto.subtle, "importKey")
    const uniqueRoot = `cache-root-${"x".repeat(32)}`
    try {
      const first = await deriveViteHubSecret(uniqueRoot, "purpose-hit")
      const second = await deriveViteHubSecret(uniqueRoot, "purpose-hit")
      expect(second).toBe(first)
      expect(importSpy).toHaveBeenCalledTimes(1)

      const splitLeft = await deriveViteHubSecret(`${uniqueRoot}\0a`, "b")
      const splitRight = await deriveViteHubSecret(uniqueRoot, "a\0b")
      expect(splitLeft).not.toBe(splitRight)
      expect(splitLeft).toBe(Buffer.from(hkdfSync("sha256", `${uniqueRoot}\0a`, "vitehub", "b", 32)).toString("hex"))
      expect(splitRight).toBe(Buffer.from(hkdfSync("sha256", uniqueRoot, "vitehub", "a\0b", 32)).toString("hex"))

      importSpy.mockRejectedValueOnce(new Error("transient crypto failure"))
      await expect(deriveViteHubSecret(uniqueRoot, "purpose-retry")).rejects.toThrow("transient crypto failure")
      const recovered = await deriveViteHubSecret(uniqueRoot, "purpose-retry")
      expect(recovered).toBe(Buffer.from(hkdfSync("sha256", uniqueRoot, "vitehub", "purpose-retry", 32)).toString("hex"))

      for (let index = 0; index < 70; index += 1) {
        const derived = await deriveViteHubSecret(uniqueRoot, `lru-purpose-${index}`)
        expect(derived).toBe(Buffer.from(hkdfSync("sha256", uniqueRoot, "vitehub", `lru-purpose-${index}`, 32)).toString("hex"))
      }
      const callsBefore = importSpy.mock.calls.length
      expect(await deriveViteHubSecret(uniqueRoot, "purpose-hit")).toBe(first)
      expect(importSpy.mock.calls.length).toBe(callsBefore + 1)
    }
    finally {
      importSpy.mockRestore()
    }
  })

  it("reads only VITEHUB_SECRET", () => {
    expect(readViteHubSecret({ NUXT_APP_SECRET: "nuxt", VITEHUB_SECRET: "vitehub" })).toBe("vitehub")
    expect(readViteHubSecret({ NUXT_APP_SECRET: "nuxt", VITEHUB_SECRET: "" })).toBeUndefined()
    expect(readViteHubSecret({ VITEHUB_SECRET: 1 })).toBeUndefined()
  })
})

describe("webhook HMAC signatures", () => {
  const body = '{"ref":"refs/heads/main"}'
  const github = `sha256=${createHmac("sha256", "secret").update(body).digest("hex")}`

  it("verifies GitHub's X-Hub-Signature-256 header", async () => {
    await expect(verifyViteHubHmacSignature("secret", github, body, githubHmacSignatureFormat)).resolves.toBe(true)
    await expect(verifyViteHubHmacSignature("secret", github.toUpperCase().replace("SHA256=", "sha256="), new TextEncoder().encode(body), githubHmacSignatureFormat)).resolves.toBe(true)
    await expect(verifyViteHubHmacSignature("other", github, body, githubHmacSignatureFormat)).resolves.toBe(false)
    await expect(verifyViteHubHmacSignature("secret", github, `${body} `, githubHmacSignatureFormat)).resolves.toBe(false)
    await expect(verifyViteHubHmacSignature("secret", github.slice(7), body, githubHmacSignatureFormat)).resolves.toBe(false)
    await expect(verifyViteHubHmacSignature("secret", null, body, githubHmacSignatureFormat)).resolves.toBe(false)
    await expect(verifyViteHubHmacSignature("", "sha256=", body, githubHmacSignatureFormat)).resolves.toBe(false)
  })

  it("verifies base64 digests and base64 keys", async () => {
    const key = Buffer.from("binary-key").toString("base64")
    const header = `v1=${createHmac("sha256", Buffer.from("binary-key")).update(body).digest("base64")}`
    await expect(verifyViteHubHmacSignature(key, header, body, { encoding: "base64", prefix: "v1=", secretEncoding: "base64" })).resolves.toBe(true)
    await expect(verifyViteHubHmacSignature("not base64!", header, body, { encoding: "base64", prefix: "v1=", secretEncoding: "base64" })).resolves.toBe(false)
    expect(decodeViteHubBase64Key(key)).toEqual(new Uint8Array(Buffer.from("binary-key")))
    expect(decodeViteHubBase64Key("")).toBeUndefined()
  })

  it("evicts cached HMAC keys past the 64-entry LRU bound without corrupting digests", async () => {
    for (let index = 0; index < 80; index += 1) {
      const secret = `lru-secret-${index}`
      const digest = await viteHubHmacSha256(secret, body)
      expect(Buffer.from(digest).toString("hex")).toBe(createHmac("sha256", secret).update(body).digest("hex"))
      const bytesKey = new Uint8Array(new TextEncoder().encode(`bytes-secret-${index}`))
      const bytesDigest = await viteHubHmacSha256(bytesKey, body)
      expect(Buffer.from(bytesDigest).toString("hex")).toBe(createHmac("sha256", bytesKey).update(body).digest("hex"))
    }
    const repeated = await viteHubHmacSha256("lru-secret-0", body)
    expect(Buffer.from(repeated).toString("hex")).toBe(createHmac("sha256", "lru-secret-0").update(body).digest("hex"))
  })

  it("verifies Stripe signatures using the hex table and rejects oversized v1 lists", async () => {
    const now = 1_700_000_000_000
    const timestamp = String(Math.floor(now / 1000))
    const secret = "whsec_hex_table"
    const payload = new TextEncoder().encode(body)
    const expected = createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex")
    await expect(verifyViteHubStripeSignature(secret, `t=${timestamp},v1=${expected}`, payload, { receivedAt: now })).resolves.toBe(true)
    const tooMany = [`t=${timestamp}`, ...Array.from({ length: 33 }, () => `v1=${expected}`)].join(",")
    await expect(verifyViteHubStripeSignature(secret, tooMany, payload, { receivedAt: now })).resolves.toBe(false)
  })
})

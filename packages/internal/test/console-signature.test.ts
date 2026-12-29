import { describe, expect, it, vi } from "vitest"

import {
  consoleBodySha256,
  consoleCallerHeader,
  consoleContentRoute,
  consoleSignatureHeader,
  consoleSignedText,
  createConsoleKeyPair,
  decodeConsoleBase64url,
  decodeConsoleCaller,
  encodeConsoleBase64url,
  encodeConsoleCaller,
  readConsolePublicKeys,
  readConsoleSigningKey,
  signConsoleBytes,
  signConsoleRequest,
  verifyConsoleSignature,
} from "../src/console-signature.ts"

const url = "https://app.example.com/_vitehub/rpc"
const body = "{\"m\":\"project.get\",\"a\":[{}],\"t\":\"q\",\"i\":\"1\"}"
const now = 1_794_400_000_000

describe("Console signatures", () => {
  it("signs the documented text, one field per line", async () => {
    const { privateKey, publicKey } = await createConsoleKeyPair()
    const headers = new Headers(await signConsoleRequest({ body, caller: { via: "cli" }, key: { name: "CI", privateKey }, method: "post", now, url }))
    const digest = await consoleBodySha256(body)
    const caller = headers.get(consoleCallerHeader)!
    expect(caller).toBe(Buffer.from("{\"via\":\"cli\"}").toString("base64url"))
    const signature = headers.get(consoleSignatureHeader)!
    expect(signature).toMatch(new RegExp(`^key=CI, t=1794400000, origin=https://app\\.example\\.com, body=${digest}, v1=[\\w-]{86}$`))
    const text = consoleSignedText({ bodySha256: digest, caller, key: "CI", method: "post", origin: "https://app.example.com", target: "/_vitehub/rpc", timestamp: "1794400000" })
    expect(text).toBe(`vitehub-signature-v1\nPOST\n/_vitehub/rpc\nhttps://app.example.com\n1794400000\nCI\n${digest}\n${caller}`)
    const key = await crypto.subtle.importKey("raw", Buffer.from(publicKey, "base64url"), { name: "Ed25519" }, false, ["verify"])
    const bytes = Buffer.from(signature.slice(signature.indexOf("v1=") + 3), "base64url")
    await expect(crypto.subtle.verify({ name: "Ed25519" }, key, bytes, new TextEncoder().encode(text))).resolves.toBe(true)
  })

  it("hashes the exact bytes: zero bytes for no body", async () => {
    expect(await consoleBodySha256()).toBe(Buffer.from(await crypto.subtle.digest("SHA-256", new Uint8Array())).toString("base64url"))
    expect(await consoleBodySha256(new TextEncoder().encode(body))).toBe(await consoleBodySha256(body))
    const padded = new Uint8Array([0xFF, ...new TextEncoder().encode(body), 0xFE])
    expect(await consoleBodySha256(padded.subarray(1, padded.length - 1))).toBe(await consoleBodySha256(body))
    const encoded = new TextEncoder().encode(body)
    const shared = new SharedArrayBuffer(encoded.length + 2)
    const sharedView = new Uint8Array(shared, 1, encoded.length)
    sharedView.set(encoded)
    expect(await consoleBodySha256(sharedView)).toBe(await consoleBodySha256(body))
    expect(encodeConsoleBase64url(sharedView)).toBe(encodeConsoleBase64url(encoded))
  })

  it("enforces canonical unpadded base64url across every trailing-bit and charset edge case", () => {
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
    const validRem2 = new Set(["A", "Q", "g", "w"])
    const validRem3 = new Set(["A", "E", "I", "M", "Q", "U", "Y", "c", "g", "k", "o", "s", "w", "0", "4", "8"])

    expect(encodeConsoleBase64url(new Uint8Array(0))).toBe("")
    expect(decodeConsoleBase64url("")).toEqual(new Uint8Array(0))

    for (const ch of alphabet) {
      const two = `A${ch}`
      const decodedTwo = decodeConsoleBase64url(two)
      if (validRem2.has(ch)) {
        expect(decodedTwo).toBeInstanceOf(Uint8Array)
        expect(encodeConsoleBase64url(decodedTwo!)).toBe(two)
      }
      else {
        expect(decodedTwo).toBeUndefined()
      }

      const three = `AA${ch}`
      const decodedThree = decodeConsoleBase64url(three)
      if (validRem3.has(ch)) {
        expect(decodedThree).toBeInstanceOf(Uint8Array)
        expect(encodeConsoleBase64url(decodedThree!)).toBe(three)
      }
      else {
        expect(decodedThree).toBeUndefined()
      }
    }

    for (const bad of ["A", "AAAAA", "AA==", "AAA=", "AAAA=", "ab+c", "ab/c", "AAAA ", " AAAA", "AA\nAA", "AA!A"]) {
      expect(decodeConsoleBase64url(bad)).toBeUndefined()
    }

    const large = Uint8Array.from({ length: 40_000 }, (_, index) => (index * 37) & 0xFF)
    const encodedLarge = encodeConsoleBase64url(large)
    expect(decodeConsoleBase64url(encodedLarge)).toEqual(large)
    const slice = large.subarray(13, 13 + 35)
    expect(decodeConsoleBase64url(encodeConsoleBase64url(slice))).toEqual(slice)

    const originalBuffer = globalThis.Buffer
    vi.stubGlobal("Buffer", undefined)
    try {
      expect(encodeConsoleBase64url(large)).toBe(encodedLarge)
      expect(decodeConsoleBase64url(encodedLarge)).toEqual(large)
      expect(decodeConsoleBase64url("AB")).toBeUndefined()
      expect(decodeConsoleBase64url("AAB")).toBeUndefined()
      expect(decodeConsoleBase64url("AA==")).toBeUndefined()
    }
    finally {
      vi.stubGlobal("Buffer", originalBuffer)
    }

    const toBase64Calls: unknown[] = []
    const fromBase64Calls: Array<{ value: string, options: unknown }> = []
    const originalToBase64 = Object.getOwnPropertyDescriptor(Uint8Array.prototype, "toBase64")
    const originalFromBase64 = Object.getOwnPropertyDescriptor(Uint8Array, "fromBase64")
    Object.defineProperty(Uint8Array.prototype, "toBase64", {
      configurable: true,
      value(this: Uint8Array, options?: unknown) {
        toBase64Calls.push(options)
        return originalBuffer.from(this.buffer, this.byteOffset, this.byteLength).toString("base64url")
      },
    })
    Object.defineProperty(Uint8Array, "fromBase64", {
      configurable: true,
      value(value: string, options?: unknown) {
        fromBase64Calls.push({ options, value })
        const decoded = originalBuffer.from(value, "base64url")
        return new Uint8Array(decoded.buffer, decoded.byteOffset, decoded.byteLength)
      },
    })
    try {
      const sample = Uint8Array.of(1, 2, 3, 4)
      const encodedSample = encodeConsoleBase64url(sample)
      expect(encodedSample).toBe("AQIDBA")
      expect(decodeConsoleBase64url(encodedSample)).toEqual(sample)
      expect(decodeConsoleBase64url("AAQ")).toEqual(Uint8Array.of(0, 4))
      expect(decodeConsoleBase64url("AB")).toBeUndefined()
      expect(toBase64Calls).toEqual([{ alphabet: "base64url", omitPadding: true }])
      expect(fromBase64Calls).toEqual([
        { options: { alphabet: "base64url", lastChunkHandling: "strict" }, value: "AQIDBA==" },
        { options: { alphabet: "base64url", lastChunkHandling: "strict" }, value: "AAQ=" },
      ])
    }
    finally {
      if (originalToBase64) Object.defineProperty(Uint8Array.prototype, "toBase64", originalToBase64)
      else Reflect.deleteProperty(Uint8Array.prototype, "toBase64")
      if (originalFromBase64) Object.defineProperty(Uint8Array, "fromBase64", originalFromBase64)
      else Reflect.deleteProperty(Uint8Array, "fromBase64")
    }
  })

  it("verifies a match and returns the caller, the key name, and the signed digest", async () => {
    const { privateKey, publicKey } = await createConsoleKeyPair()
    const caller = { team: { id: "t", role: "owner" }, user: { email: "ada@example.com", id: "u", name: "Ada" }, via: "console" } as const
    const headers = new Headers(await signConsoleRequest({ body, caller, key: { name: "CONSOLE_3F9A12BC", privateKey }, method: "POST", now, url }))
    const keys = readConsolePublicKeys({ OTHER: "x", VITEHUB_CONSOLE_KEY_CONSOLE_3F9A12BC: ` ${publicKey} ` })
    if (!(keys instanceof Map)) throw new Error(keys.message)
    await expect(verifyConsoleSignature({ headers, keys, method: "POST", now: now + 299_000, origin: "https://app.example.com/base", url })).resolves.toEqual({
      bodySha256: await consoleBodySha256(body),
      caller,
      key: "CONSOLE_3F9A12BC",
      ok: true,
    })
    await expect(verifyConsoleSignature({ headers, keys, method: "POST", now: now + 301_000, origin: "https://app.example.com", url })).resolves.toMatchObject({ code: "CONSOLE_SIGNATURE_STALE", message: expect.stringContaining("5 minutes ago") })
    await expect(verifyConsoleSignature({ headers, keys, method: "PUT", now, origin: "https://app.example.com", url })).resolves.toMatchObject({ code: "CONSOLE_SIGNATURE_INVALID" })
  })

  it("names the caller header when the app does not know the caller", async () => {
    const { privateKey, publicKey } = await createConsoleKeyPair()
    const headers = new Headers(await signConsoleRequest({ body, caller: { user: { id: "u" }, via: "console" }, key: { name: "CI", privateKey }, method: "POST", now, url }))
    headers.set(consoleCallerHeader, Buffer.from(JSON.stringify({ surface: "agent", user: { id: "u" }, via: "console" })).toString("base64url"))
    const keys = readConsolePublicKeys({ VITEHUB_CONSOLE_KEY_CI: publicKey })
    if (!(keys instanceof Map)) throw new Error(keys.message)
    await expect(verifyConsoleSignature({ headers, keys, method: "POST", now, origin: "https://app.example.com", url })).resolves.toMatchObject({
      code: "CONSOLE_SIGNATURE_INVALID",
      message: expect.stringContaining("upgrade vite-hub in the app"),
    })
  })

  it.each([
    ["a CLI caller", { via: "cli" }],
    ["a Console caller without a team", { user: { id: "u" }, via: "console" }],
    ["a Console caller with a verified email", { user: { id: "u", email: "ada@example.com", emailVerified: true }, via: "console" }],
    ["a call of the Console MCP", { surface: "mcp", team: { id: "t" }, user: { id: "u" }, via: "console" }],
    ["a confirmed call of the Console MCP", { confirmed: true, surface: "mcp", user: { id: "u" }, via: "console" }],
    ["a read-only call of the Console MCP", { readOnly: true, surface: "mcp", user: { id: "u" }, via: "console" }],
    ["a confirmed CLI call forwarded by the Console", { confirmed: true, surface: "cli", user: { id: "u" }, via: "console" }],
    ["a Console caller limited to sections", { sections: ["comments:read", "kv"], team: { id: "t", role: "member" }, user: { id: "u" }, via: "console" }],
    ["all 64 sections at the longest allowed length", { sections: Array.from({ length: 64 }, (_, index) => `${String(index).padStart(64, "s")}:read`), user: { id: "u" }, via: "console" }],
    ["a Console caller limited to no section", { sections: [], user: { id: "u" }, via: "console" }],
  ])("reads %s", (_name, caller) => {
    expect(decodeConsoleCaller(Buffer.from(JSON.stringify(caller)).toString("base64url"))).toEqual(caller)
  })

  it("ignores the fields of a newer Console that it does not know", () => {
    const newer = { protocol: 2, surface: "mcp", team: { id: "t", plan: "pro", role: "owner" }, user: { avatar: "a.png", id: "u" }, via: "console" }
    expect(decodeConsoleCaller(Buffer.from(JSON.stringify(newer)).toString("base64url"))).toEqual({ surface: "mcp", team: { id: "t", role: "owner" }, user: { id: "u" }, via: "console" })
    expect(decodeConsoleCaller(Buffer.from(JSON.stringify({ protocol: 2, via: "cli" })).toString("base64url"))).toEqual({ via: "cli" })
  })

  it.each([
    ["a CLI caller with a user", { user: { id: "u" }, via: "cli" }],
    ["a Console caller without a user", { via: "console" }],
    ["an empty user id", { user: { id: "" }, via: "console" }],
    ["an unknown via", { via: "agent" }],
    ["a role that is not text", { team: { id: "t", role: 1 }, user: { id: "u" }, via: "console" }],
    ["an unknown surface", { surface: "agent", user: { id: "u" }, via: "console" }],
    ["a confirmation without an explicit surface", { confirmed: true, user: { id: "u" }, via: "console" }],
    ["a confirmation that is not true", { confirmed: "yes", surface: "mcp", user: { id: "u" }, via: "console" }],
    ["a read-only flag that is not true", { readOnly: false, user: { id: "u" }, via: "console" }],
    ["sections that are not a list", { sections: "comments", user: { id: "u" }, via: "console" }],
    ["a section that is not text", { sections: [1], user: { id: "u" }, via: "console" }],
    ["a malformed section object", { sections: [{ toString: 1 }], user: { id: "u" }, via: "console" }],
    ["a scoped section", { sections: ["blob:media"], user: { id: "u" }, via: "console" }],
    ["a section with another suffix", { sections: ["comments:write"], user: { id: "u" }, via: "console" }],
    ["a section id with capitals", { sections: ["Comments"], user: { id: "u" }, via: "console" }],
    ["more sections than the limit", { sections: Array.from({ length: 65 }, (_, index) => `s${index}`), user: { id: "u" }, via: "console" }],
    ["a CLI caller with sections", { sections: ["kv"], via: "cli" }],
  ])("refuses %s", (_name, caller) => {
    expect(decodeConsoleCaller(Buffer.from(JSON.stringify(caller)).toString("base64url"))).toBeUndefined()
  })

  it("signs a caller with sections as v2, which only a v2 verifier accepts", async () => {
    const { privateKey, publicKey } = await createConsoleKeyPair()
    const keys = readConsolePublicKeys({ VITEHUB_CONSOLE_KEY_CI: publicKey })
    if (!(keys instanceof Map)) throw new Error(keys.message)
    const caller = { sections: ["comments:read", "comments:read"], user: { id: "u" }, via: "console" } as const
    const headers = new Headers(await signConsoleRequest({ body, caller, key: { name: "CI", privateKey }, method: "POST", now, url }))
    const signature = headers.get(consoleSignatureHeader)!
    expect(signature).toMatch(/, v2=[\w-]{86}$/)
    const verify = (changed: Headers) => verifyConsoleSignature({ headers: changed, keys, method: "POST", now, origin: "https://app.example.com", url })
    await expect(verify(headers)).resolves.toMatchObject({ caller: { sections: ["comments:read"], user: { id: "u" }, via: "console" }, ok: true })
    const digest = await consoleBodySha256(body)
    const v1Text = consoleSignedText({ bodySha256: digest, caller: headers.get(consoleCallerHeader)!, key: "CI", method: "POST", origin: "https://app.example.com", target: "/_vitehub/rpc", timestamp: "1794400000" })
    const key = await crypto.subtle.importKey("raw", Buffer.from(publicKey, "base64url"), { name: "Ed25519" }, false, ["verify"])
    const bytes = Buffer.from(signature.slice(signature.indexOf("v2=") + 3), "base64url")
    await expect(crypto.subtle.verify({ name: "Ed25519" }, key, bytes, new TextEncoder().encode(v1Text))).resolves.toBe(false)
    const asV1 = new Headers(headers)
    asV1.set(consoleSignatureHeader, signature.replace("v2=", "v1="))
    await expect(verify(asV1)).resolves.toMatchObject({ code: "CONSOLE_SIGNATURE_INVALID", message: expect.stringContaining("must sign with vitehub-signature-v2") })
    const both = new Headers(headers)
    both.set(consoleSignatureHeader, `${signature}, v1=${signature.slice(signature.indexOf("v2=") + 3)}`)
    await expect(verify(both)).resolves.toMatchObject({ code: "CONSOLE_SIGNATURE_INVALID", message: expect.stringContaining("malformed") })
    const plain = new Headers(await signConsoleRequest({ body, caller: { user: { id: "u" }, via: "console" }, key: { name: "CI", privateKey }, method: "POST", now, url }))
    expect(plain.get(consoleSignatureHeader)).toMatch(/, v1=[\w-]{86}$/)
    plain.set(consoleSignatureHeader, plain.get(consoleSignatureHeader)!.replace("v1=", "v2="))
    await expect(verify(plain)).resolves.toMatchObject({ code: "CONSOLE_SIGNATURE_INVALID", message: expect.stringContaining("needs a caller with sections") })
  })

  it("round-trips a caller", () => {
    const caller = { user: { id: "u", name: "Ada" }, via: "console" } as const
    expect(decodeConsoleCaller(encodeConsoleCaller(caller))).toEqual(caller)
    expect(decodeConsoleCaller("not base64url!")).toBeUndefined()
  })

  it("caches imported Ed25519 verify keys per raw key and invalidates immediately on rotation", async () => {
    const first = await createConsoleKeyPair()
    const second = await createConsoleKeyPair()
    const firstHeaders = new Headers(await signConsoleRequest({ body, caller: { via: "cli" }, key: { name: "ROTATE", privateKey: first.privateKey }, method: "POST", now, url }))
    const secondHeaders = new Headers(await signConsoleRequest({ body, caller: { via: "cli" }, key: { name: "ROTATE", privateKey: second.privateKey }, method: "POST", now, url }))
    const importSpy = vi.spyOn(crypto.subtle, "importKey")
    try {
      const firstKeys = readConsolePublicKeys({ VITEHUB_CONSOLE_KEY_ROTATE: first.publicKey })
      if (!(firstKeys instanceof Map)) throw new Error(firstKeys.message)
      for (let round = 0; round < 5; round++) {
        await expect(verifyConsoleSignature({ headers: firstHeaders, keys: firstKeys, method: "POST", now, origin: "https://app.example.com", url })).resolves.toMatchObject({ ok: true })
      }
      expect(importSpy).toHaveBeenCalledTimes(1)

      const rotatedKeys = readConsolePublicKeys({ VITEHUB_CONSOLE_KEY_ROTATE: second.publicKey })
      if (!(rotatedKeys instanceof Map)) throw new Error(rotatedKeys.message)
      await expect(verifyConsoleSignature({ headers: firstHeaders, keys: rotatedKeys, method: "POST", now, origin: "https://app.example.com", url })).resolves.toMatchObject({ code: "CONSOLE_SIGNATURE_INVALID", ok: false })
      await expect(verifyConsoleSignature({ headers: secondHeaders, keys: rotatedKeys, method: "POST", now, origin: "https://app.example.com", url })).resolves.toMatchObject({ ok: true })
      expect(importSpy).toHaveBeenCalledTimes(2)

      const current = firstKeys.get("ROTATE")
      const replacement = rotatedKeys.get("ROTATE")
      if (!current || !replacement) throw new Error("Missing rotation key")
      current.set(replacement)
      await expect(verifyConsoleSignature({ headers: firstHeaders, keys: firstKeys, method: "POST", now, origin: "https://app.example.com", url })).resolves.toMatchObject({ ok: false })
      const original = readConsolePublicKeys({ VITEHUB_CONSOLE_KEY_ROTATE: first.publicKey })
      if (!(original instanceof Map)) throw new Error(original.message)
      expect(original.get("ROTATE")).not.toEqual(replacement)
      expect(importSpy).toHaveBeenCalledTimes(2)
    }
    finally {
      importSpy.mockRestore()
    }
  })

  it("caches imported private signing keys per seed and still rejects malformed seeds", async () => {
    const first = await createConsoleKeyPair()
    const second = await createConsoleKeyPair()
    const payload = new TextEncoder().encode("payload")
    const importSpy = vi.spyOn(crypto.subtle, "importKey")
    try {
      for (let round = 0; round < 5; round++) {
        await signConsoleBytes({ name: "SIGN_A", privateKey: first.privateKey }, payload)
      }
      expect(importSpy).toHaveBeenCalledTimes(1)

      await signConsoleBytes({ name: "SIGN_B", privateKey: second.privateKey }, payload)
      expect(importSpy).toHaveBeenCalledTimes(2)

      await signConsoleBytes({ name: "SIGN_A", privateKey: ` ${first.privateKey} ` }, payload)
      expect(importSpy).toHaveBeenCalledTimes(2)

      await expect(signConsoleBytes({ name: "SIGN_BAD", privateKey: "not-a-valid-seed" }, payload)).rejects.toThrow()
      expect(importSpy).toHaveBeenCalledTimes(2)
    }
    finally {
      importSpy.mockRestore()
    }
  })

  it("reads one CLI signing key from the env, and refuses two or a malformed one", async () => {
    const { privateKey } = await createConsoleKeyPair()
    expect(readConsoleSigningKey({})).toBeUndefined()
    expect(readConsoleSigningKey({ VITEHUB_CONSOLE_PRIVATE_KEY_CI: privateKey })).toEqual({ name: "CI", privateKey })
    expect(() => readConsoleSigningKey({ VITEHUB_CONSOLE_PRIVATE_KEY_A: privateKey, VITEHUB_CONSOLE_PRIVATE_KEY_B: privateKey })).toThrow("Set one VITEHUB_CONSOLE_PRIVATE_KEY_<NAME> variable")
    expect(() => readConsoleSigningKey({ VITEHUB_CONSOLE_PRIVATE_KEY_CI: "ab".repeat(32) })).toThrow("43-character private key")
    expect(() => readConsoleSigningKey({ "VITEHUB_CONSOLE_PRIVATE_KEY_ci-key": privateKey })).toThrow("43-character private key")
  })
})

describe("signed Content room paths", () => {
  const room = "https://app.example.test/base/_vitehub/realtime/content/blog/folder/post"
  const headers = new Headers({ upgrade: "websocket" })

  it("only accepts document sockets and explicit saves below the app mount", () => {
    expect(consoleContentRoute(new URL("/_vitehub/realtime/content/about?clientId=1", room), "GET", headers)).toBe("connect")
    expect(consoleContentRoute(new URL(room + "?clientId=42&editor=2&epoch=a"), "GET", headers)).toBe("connect")
    expect(consoleContentRoute(new URL(room + "?document=save"), "POST", new Headers())).toBe("save")
    expect(consoleContentRoute(new URL(room + "?document=refresh"), "POST", new Headers())).toBeUndefined()
    expect(consoleContentRoute(new URL(room + "?clientId=42"), "GET", new Headers())).toBeUndefined()
  })

  it.each(["content/", "comments/posts/post", "content//post", "content/blog/a%2Fb", "content/blog/post?clientId=3&notices=1", "content/blog/post?clientId=2&clientId=3"])("rejects %s", (path) => {
    const url = new URL("/_vitehub/realtime/" + path, room)
    if (!url.search) url.search = "?clientId=1"
    expect(consoleContentRoute(url, "GET", headers)).toBeUndefined()
  })
})

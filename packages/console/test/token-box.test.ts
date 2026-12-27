import { describe, expect, it, vi } from "vitest"

import { consoleSecretProblem, openConsoleValue, openProjectKey, sealConsoleValue, sealProjectKey } from "../src/token-box.ts"

const secret = "a".repeat(64)

describe("project key box", () => {
  it("opens a sealed key only with the same secret and project", async () => {
    const sealed = await sealProjectKey(secret, "project-a", "key-a")
    expect(sealed).toMatch(/^v1\.[\w-]+\.[\w-]+$/)
    expect(sealed).not.toContain("key-a")
    await expect(openProjectKey(secret, "project-a", sealed)).resolves.toBe("key-a")
    await expect(openProjectKey("b".repeat(64), "project-a", sealed)).resolves.toBeUndefined()
    await expect(openProjectKey(secret, "project-b", sealed)).resolves.toBeUndefined()
  })

  it.each([
    ["another format", "v2.abc.def"],
    ["a changed ciphertext", "flip"],
    ["a short iv", "v1.AAAA.AAAA"],
    ["an extra part", "extra"],
    ["an iv of invalid base64url length", "v1.AAAAA.AAAA"],
    ["a ciphertext of invalid base64url length", "v1.AAAAAAAAAAAAAAAA.A"],
  ])("refuses %s", async (_, kind) => {
    const sealed = await sealProjectKey(secret, "p", "t")
    const value = kind === "flip"
      ? `${sealed.slice(0, -2)}${sealed.endsWith("AA") ? "BB" : "AA"}`
      : kind === "extra" ? `${sealed}.AAAA` : kind
    await expect(openProjectKey(secret, "p", value)).resolves.toBeUndefined()
  })

  it.each([
    [undefined, "Set VITEHUB_CONSOLE_SECRET"],
    ["  ", "Set VITEHUB_CONSOLE_SECRET"],
    ["short", "fewer than 32 characters"],
  ])("says how to set a missing or short secret: %j", (value, message) => {
    expect(consoleSecretProblem(value)).toContain(message)
  })

  it("accepts a secret of 32 characters or more", () => {
    expect(consoleSecretProblem(secret)).toBeUndefined()
  })

  it("caches HKDF-derived keys per trimmed secret and purpose", async () => {
    const uniqueSecret = `cache-${crypto.randomUUID()}-${"x".repeat(32)}`
    const derive = vi.spyOn(crypto.subtle, "deriveKey")
    const sealedProject = await sealConsoleValue(uniqueSecret, "project key", "p1", "val-1")
    const sealedMcp = await sealConsoleValue(uniqueSecret, "mcp records", "m1", "val-2")
    expect(derive).toHaveBeenCalledTimes(2)

    for (let index = 0; index < 10; index++) {
      await expect(openConsoleValue(` ${uniqueSecret} `, "project key", "p1", sealedProject)).resolves.toBe("val-1")
      await expect(openConsoleValue(uniqueSecret, "mcp records", "m1", sealedMcp)).resolves.toBe("val-2")
    }
    expect(derive).toHaveBeenCalledTimes(2)
    await expect(openConsoleValue(uniqueSecret, "mcp records", "p1", sealedProject)).resolves.toBeUndefined()
    derive.mockRestore()
  })
})

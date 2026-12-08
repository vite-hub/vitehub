import { describe, expect, it } from "vitest"

import { createBrowser } from "../src/client.ts"
import { browserErrorDiagnostics } from "../src/error-diagnostics.ts"
import { localBrowser } from "../src/drivers/local.ts"
import { defineBrowser } from "../src/runtime.ts"

type RuntimeErrorCode = Extract<keyof typeof browserErrorDiagnostics, `BROWSER_R${string}`>

const fixedCodes = Object.keys(browserErrorDiagnostics).filter((code): code is RuntimeErrorCode => /^BROWSER_R\d{4}$/.test(code))

describe("Browser runtime error fixes", () => {
  it("gives each Browser runtime code a fix and its own docs page", () => {
    for (const code of fixedCodes) {
      const error = browserErrorDiagnostics[code]({ message: "m" })
      expect(error.fix, code).toMatch(/\S/)
      expect(error.docs, code).toBe(`https://vitehub.dev/docs/browser/diagnostics/${code.toLowerCase()}`)
    }
  })

  it("asks for a provider in createBrowser()", () => {
    expect(() => createBrowser({} as never)).toThrow(expect.objectContaining({
      code: "BROWSER_R0004",
      fix: expect.stringContaining("`createBrowser({ driver:"),
    }))
  })

  it("asks for `driver` when createBrowser() gets the former provider option", () => {
    expect(() => createBrowser({ provider: localBrowser({ executablePath: "/usr/bin/chromium" }) } as never)).toThrow(expect.objectContaining({
      code: "BROWSER_R0004",
      fix: expect.stringContaining("`createBrowser({ driver:"),
    }))
  })

  it("asks for a Chromium path string in localBrowser()", () => {
    expect(() => localBrowser({ executablePath: "" })).toThrow(expect.objectContaining({
      code: "BROWSER_R0007",
      fix: expect.stringContaining("`localBrowser({ executablePath })`"),
    }))
  })

  it("names the startupTimeout range", () => {
    expect(() => localBrowser({ executablePath: "/usr/bin/chromium", startupTimeout: "0ms" })).toThrow(expect.objectContaining({
      code: "BROWSER_R0008",
      fix: expect.stringContaining("`startupTimeout` of `localBrowser()`"),
    }))
  })

  it("asks for a Browser Definition handler", () => {
    expect(() => defineBrowser(undefined as never)).toThrow(expect.objectContaining({
      code: "BROWSER_DEFINITION_INVALID",
      fix: expect.stringContaining("`defineBrowser()`"),
    }))
  })

  it("names the object form when a Definition passes only a handler", () => {
    const handler = async () => "title"
    expect(() => defineBrowser(handler as never)).toThrow(expect.objectContaining({
      code: "BROWSER_DEFINITION_INVALID",
      message: "`defineBrowser()` expects one object with `handler`.",
      fix: expect.stringContaining("defineBrowser({ viewport: { width: 1280, height: 800 }, handler:"),
    }))
  })

  it.each([
    [{ handler: async () => {}, viewport: { width: 0, height: 800 } }, "`viewport` must have an integer `width` and `height` from 1 to 10000."],
    [{ handler: async () => {}, userAgent: "" }, "`userAgent` must be a non-empty string."],
    [{ handler: async () => {}, locale: "en" }, "`defineBrowser()` does not support the \"locale\" option."],
  ])("rejects invalid page options %#", (definition, message) => {
    expect(() => defineBrowser(definition as never)).toThrow(expect.objectContaining({ code: "BROWSER_DEFINITION_INVALID", message }))
  })

  it.each([
    [[], "`extensions` must be an object with `paths`."],
    [{ paths: "./extension" }, "`extensions.paths` must be an array of folder paths."],
    [{ paths: ["./extension"], required: "no" }, "`extensions.required` must be a boolean."],
    [{ paths: ["./extension"], incognito: true }, "`extensions` does not support the \"incognito\" option."],
  ])("rejects invalid extensions %#", (extensions, message) => {
    expect(() => defineBrowser({ handler: async () => {}, extensions } as never)).toThrow(expect.objectContaining({ code: "BROWSER_EXTENSIONS_INVALID", message }))
  })
})

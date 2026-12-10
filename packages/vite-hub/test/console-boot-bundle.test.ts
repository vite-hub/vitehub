import { describe, expect, it } from "vitest"

import { consoleBootLucideNames, consoleLucideNames, consoleRouteLucideNames } from "../src/console/icon-bundle.ts"
import { consoleBootErrorDefinitions, consoleBootErrorDiagnostics, consoleClientErrorDefinitions, consoleClientErrorDiagnostics } from "../src/console/runtime/client-diagnostics.ts"
import { viteHubErrorDiagnostics } from "../src/error-diagnostics.ts"

describe("Console boot icon split", () => {
  it("keeps boot Lucide icons separate from lazy route icons without dropping any icon", () => {
    const boot = consoleBootLucideNames()
    const routes = consoleRouteLucideNames()
    const all = consoleLucideNames()

    expect(boot.length).toBeGreaterThan(0)
    expect(boot.length).toBeLessThan(40)
    expect(routes.length).toBeGreaterThan(100)
    expect(boot).toEqual(expect.arrayContaining(["gauge", "github", "key-round", "loader-circle", "search", "settings"]))
    expect(boot.filter(name => routes.includes(name))).toEqual([])
    expect([...boot, ...routes].sort()).toEqual(all)
  })
})

describe("Console client diagnostics", () => {
  it("preserves exact code, fix, and docs for every boot and route client diagnostic", () => {
    for (const code of Object.keys(consoleBootErrorDefinitions) as Array<keyof typeof consoleBootErrorDefinitions>) {
      const client = consoleBootErrorDiagnostics[code]({ message: "m" })
      const full = viteHubErrorDiagnostics[code]({ message: "m" })
      expect({ code: client.code, docs: client.docs, fix: client.fix, message: client.message }).toEqual({
        code: full.code,
        docs: full.docs,
        fix: full.fix,
        message: full.message,
      })
    }

    for (const code of Object.keys(consoleClientErrorDefinitions) as Array<keyof typeof consoleClientErrorDefinitions>) {
      const params = { message: "m", subject: "This value" as const }
      const client = consoleClientErrorDiagnostics[code](params)
      const full = viteHubErrorDiagnostics[code](params)
      expect({ code: client.code, docs: client.docs, fix: client.fix, message: client.message }).toEqual({
        code: full.code,
        docs: full.docs,
        fix: full.fix,
        message: full.message,
      })
    }
  })
})

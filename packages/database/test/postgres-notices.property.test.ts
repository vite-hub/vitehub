import fc from "fast-check"
import { afterEach, describe, expect, it, vi } from "vitest"

import { propertyRuns } from "../../internal/test-utils/property.ts"
import { printPostgresWarning } from "../src/runtime/postgres-database.ts"

afterEach(() => {
  vi.restoreAllMocks()
})

const severity = fc.oneof(
  fc.constantFrom("NOTICE", "WARNING", "INFO", "LOG", "DEBUG", "ERROR", "warning", ""),
  fc.string({ maxLength: 8 }),
)

describe("Postgres server notices (#3907)", () => {
  it("prints a notice only when its severity is WARNING, and never on stdout", () => {
    fc.assert(fc.property(severity, fc.string({ maxLength: 20 }), (level, message) => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
      const log = vi.spyOn(console, "log").mockImplementation(() => {})
      const info = vi.spyOn(console, "info").mockImplementation(() => {})
      printPostgresWarning({ message, severity: level })
      expect(warn).toHaveBeenCalledTimes(level === "WARNING" ? 1 : 0)
      if (level === "WARNING") expect(String(warn.mock.calls[0]![0])).toContain(message)
      expect(log).not.toHaveBeenCalled()
      expect(info).not.toHaveBeenCalled()
      vi.restoreAllMocks()
    }), propertyRuns())
  })
})

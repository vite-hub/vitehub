import fc from "fast-check"
import { describe, expect, it } from "vitest"

import { hostileJson, hostilePath, propertyRuns } from "../../internal/test-utils/property.ts"
import { isRuntimeDiagnostic } from "../src/diagnostics.ts"
import { runtimeErrorDiagnostics } from "../src/error-diagnostics.ts"
import { createExecutionBudget } from "../src/execution-budget.ts"
import { hostedConsoleUrl } from "../src/hosted-console.ts"
import { deserializeResponse, isSerializedResponse } from "../src/response.ts"
import { defineErrors } from "../src/result.ts"

function thrown(run: () => unknown): unknown {
  try {
    run()
  }
  catch (error) {
    return error
  }
  return undefined
}

function expectCatalogError(error: unknown, code: string): void {
  expect(isRuntimeDiagnostic(error)).toBe(true)
  expect(error).toMatchObject({ code, fix: expect.stringMatching(/\S/) })
}

describe("runtime error properties", () => {
  it("throws RUNTIME_SERIALIZED_RESPONSE_INVALID with a fix for any record that is not a serialized Response (#4534)", () => {
    fc.assert(fc.property(hostileJson, (value) => {
      fc.pre(!isSerializedResponse(value))
      expectCatalogError(thrown(() => deserializeResponse(value as never)), "RUNTIME_SERIALIZED_RESPONSE_INVALID")
    }), propertyRuns())
  })

  it("builds a Console link or throws RUNTIME_CONSOLE_PATH_INVALID with a fix for any path (#4534)", () => {
    fc.assert(fc.property(hostilePath, (path) => {
      const error = thrown(() => hostedConsoleUrl("https://app.example.com", path, "https://console.example.com"))
      if (error === undefined) expect(new URL(hostedConsoleUrl("https://app.example.com", path, "https://console.example.com")).origin).toBe("https://console.example.com")
      else expectCatalogError(error, "RUNTIME_CONSOLE_PATH_INVALID")
    }), propertyRuns())
  })

  it("throws RUNTIME_EXECUTION_BUDGET_AMOUNT_INVALID with a fix for any amount that is not a finite number of 0 or more (#4534)", () => {
    const amount = fc.oneof(fc.double({ max: -Number.MIN_VALUE }), fc.constantFrom(Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY))
    fc.assert(fc.property(amount, fc.constantFrom("inputBytes", "outputBytes", "retries", "toolCalls"), (value, counter: "inputBytes" | "outputBytes" | "retries" | "toolCalls") => {
      const budget = createExecutionBudget()
      try {
        expectCatalogError(thrown(() => budget.consume(counter, value)), "RUNTIME_EXECUTION_BUDGET_AMOUNT_INVALID")
      }
      finally {
        budget.dispose()
      }
    }), propertyRuns())
  })

  it("throws RUNTIME_EXECUTION_BUDGET_EXCEEDED with the counter and limit on the first call past the limit (#4562)", () => {
    fc.assert(fc.property(fc.nat({ max: 20 }), fc.nat({ max: 25 }), (limit, calls) => {
      const budget = createExecutionBudget({ maxToolCalls: limit })
      try {
        for (let call = 1; call <= calls; call += 1) {
          const error = thrown(() => budget.recordToolCall())
          if (call <= limit) {
            expect(error).toBeUndefined()
            continue
          }
          expectCatalogError(error, "RUNTIME_EXECUTION_BUDGET_EXCEEDED")
          expect(error).toMatchObject({ counter: "toolCalls", limit })
          return
        }
      }
      finally {
        budget.dispose()
      }
    }), propertyRuns())
  })

  it("gives each runtime error that #4519 named a fix, whatever its message (#4519)", () => {
    const codes = ["RUNTIME_R0001", "RUNTIME_R0002", "RUNTIME_R0003", "RUNTIME_R0004", "RUNTIME_R0005", "RUNTIME_R0006", "RUNTIME_R0007", "RUNTIME_R0009", "RUNTIME_R0010", "RUNTIME_R0011", "RUNTIME_R0015", "RUNTIME_R0016"] as const
    fc.assert(fc.property(fc.constantFrom(...codes), fc.string({ unit: "binary" }), (code, message) => {
      expectCatalogError(runtimeErrorDiagnostics[code]({ message }), code)
    }), propertyRuns())
  })

  it("links each code of a catalog to its own docs page (#3583)", () => {
    const code = fc.stringMatching(/^[A-Z][A-Z0-9_]{0,30}$/).filter(value => value !== "IS")
    const docs = fc.constantFrom("https://vitehub.dev/docs/example/diagnostics", "https://example.com/errors")
    fc.assert(fc.property(fc.uniqueArray(code, { minLength: 1, maxLength: 4 }), docs, (names, base) => {
      const catalog = defineErrors({ docs: base, codes: Object.fromEntries(names.map(name => [name, { why: "Failed.", fix: "Retry." }])) })
      for (const name of names) {
        const create = Reflect.get(catalog, name) as () => { docs?: string }
        expect(create().docs).toBe(`${base}/${name.toLowerCase()}`)
      }
    }), propertyRuns())
  })
})

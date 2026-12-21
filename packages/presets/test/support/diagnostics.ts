import { expect } from "vitest"
import { presetsErrorDiagnostics } from "../../src/error-diagnostics.ts"

export function expectDiagnosticFixes(codes: readonly (keyof typeof presetsErrorDiagnostics)[]): void {
  for (const code of codes) {
    const error = (presetsErrorDiagnostics[code] as (params: { message: string }) => Error & { fix?: string, docs?: string })({ message: "m" })
    expect(error.fix, code).toMatch(/\S/)
    expect(error.docs, code).toBe(`https://vitehub.dev/docs/presets/diagnostics/${code.toLowerCase()}`)
  }
}

import { describe, expect, it } from "vitest"

import { builtinConsoleOperationManifest } from "../src/console/builtin-operations-manifest.ts"
import { loadConsoleOperations } from "../src/console/operation-modules.ts"

describe("built-in Console operation manifest parity", () => {
  it("matches every built-in Console operation loaded by loadConsoleOperations()", async () => {
    const loaded = await loadConsoleOperations()
    const actual = loaded.map(operation => ({
      name: operation.name,
      kind: operation.kind,
      section: typeof operation.section === "function" ? null : operation.section,
      ...(operation.cli?.command ? { cliCommand: operation.cli.command } : {}),
      ...(operation.exclude?.cli !== undefined ? { excludeCli: true as const } : {}),
    }))
    expect(builtinConsoleOperationManifest).toEqual(actual)
  })
})

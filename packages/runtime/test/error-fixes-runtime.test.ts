import { expect, it } from "vitest"

import { normalizeRuntimeDiagnosticError } from "../src/index.ts"
import { createProcessReconciler } from "../src/internal/node.ts"

it("tells the developer which maxDepth normalizeRuntimeDiagnosticError() takes", () => {
  expect(() => normalizeRuntimeDiagnosticError(new Error("boom"), { maxDepth: -1 })).toThrow(expect.objectContaining({
    code: "RUNTIME_R0001",
    fix: expect.stringContaining("`maxDepth`"),
  }))
})

it("tells the developer which intervalMs the process reconciler takes", () => {
  expect(() => createProcessReconciler({ intervalMs: 0, run: async () => {} })).toThrow(expect.objectContaining({
    code: "RUNTIME_R0009",
    fix: expect.stringContaining("`intervalMs`"),
  }))
})

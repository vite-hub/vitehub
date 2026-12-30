import { describe, expect, it } from "vitest"

import { sandboxTaskErrorDiagnostics } from "../../src/task/error-diagnostics.ts"
import { defineSandboxTask, useSandboxTask } from "../../src/task/index.ts"
import { codeRange, createMessageDiagnostic } from "../support/sandbox.ts"

const fixedCodes = [
  ...codeRange("SANDBOX_TASK_R", 1, 4),
  ...codeRange("SANDBOX_TASK_R", 6, 13),
  ...codeRange("SANDBOX_TASK_R", 15, 39),
  ...codeRange("SANDBOX_TASK_R", 41, 42),
  ...codeRange("SANDBOX_TASK_R", 45, 46),
  ...codeRange("SANDBOX_TASK_R", 52, 76),
]

describe("Sandbox Task runtime error fixes", () => {
  it("gives each fixed Sandbox Task runtime code a fix and its own docs page", () => {
    expect(fixedCodes).toHaveLength(66)
    for (const fixedCode of fixedCodes) {
      const error = createMessageDiagnostic(sandboxTaskErrorDiagnostics, fixedCode)
      expect(error.fix, fixedCode).toMatch(/\S/)
      expect(error.docs, fixedCode).toBe(`https://vitehub.dev/docs/sandbox/diagnostics/${fixedCode.toLowerCase()}`)
    }
  })

  it("asks for the Sandbox Task name", async () => {
    expect((await useSandboxTask("").run())[0]).toMatchObject({
      code: "SANDBOX_TASK_R0052",
      fix: expect.stringContaining("`useSandboxTask(\"release-notes\")`"),
    })
  })

  it("asks for a boolean project option", () => {
    expect(() => defineSandboxTask({ run: () => "ok", project: "yes" } as never)).toThrow(expect.objectContaining({
      code: "SANDBOX_TASK_R0073",
      fix: expect.stringContaining("`project` of `defineSandboxTask()`"),
    }))
  })

  it("asks for an options object", () => {
    expect(() => defineSandboxTask(undefined as never)).toThrow(expect.objectContaining({
      code: "SANDBOX_TASK_R0072",
      fix: expect.stringContaining("`defineSandboxTask({ run })`"),
    }))
  })
})

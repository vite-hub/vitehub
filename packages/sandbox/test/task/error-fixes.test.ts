import { writeFile } from "node:fs/promises"
import { join } from "node:path"

import { expect, it } from "vitest"

import { extractSandboxTaskDefinitionMetadata } from "../../src/task/definition-options.ts"
import { sandboxTaskErrorDiagnostics } from "../../src/task/error-diagnostics.ts"
import { defineSandboxTask } from "../../src/task/runtime/registry.ts"
import { codeRange, createMessageDiagnostic } from "../support/sandbox.ts"
import { tempRoot } from "../support/temp-root.ts"

const fixedCodes = codeRange("SANDBOX_TASK_C", 1, 13)

async function definitionFile(source: string) {
  const file = join(await tempRoot("vitehub-sandbox-task-error-fixes-"), "task.ts")
  await writeFile(file, source)
  return file
}

it("gives each Sandbox Task definition code a fix and its own docs page", () => {
  for (const code of fixedCodes) {
    const error = createMessageDiagnostic(sandboxTaskErrorDiagnostics, code)
    expect(error.fix, code).toMatch(/\S/)
    expect(error.docs, code).toBe(`https://vitehub.dev/docs/sandbox/diagnostics/${code.toLowerCase()}`)
  }
})

it("lists the accepted options in the fix of an unknown option", () => {
  expect(() => defineSandboxTask({ run: async () => {}, retries: 3 } as never)).toThrow(expect.objectContaining({
    code: "SANDBOX_TASK_C0012",
    fix: expect.stringContaining("`run`, `timeout`, `env`, `transfer`, and `project`"),
    message: "[vitehub] `defineSandboxTask()` supports only portable Sandbox options (run, timeout, env, transfer, project). Unsupported keys: retries.",
  }))
})

it("keeps the transfer option of a Definition", () => {
  const transfer = { maxInputBytes: 2_097_152, maxSidecars: 8 }
  expect(defineSandboxTask({ run: async () => {}, transfer }).options).toEqual({ transfer })
})

it("names run in the fix of a missing run function", () => {
  expect(() => defineSandboxTask({ run: "run" } as never)).toThrow(expect.objectContaining({
    code: "SANDBOX_TASK_C0010",
    fix: expect.stringContaining("`run`"),
  }))
})

it("names project in the fix of a project option that the build cannot read", async () => {
  const file = await definitionFile("import { defineSandboxTask } from '@vite-hub/sandbox/task'\nexport default defineSandboxTask({ project: 'yes', run: async () => {} })\n")
  await expect(extractSandboxTaskDefinitionMetadata(file)).rejects.toMatchObject({
    code: "SANDBOX_TASK_C0008",
    fix: expect.stringContaining("`project`"),
  })
})

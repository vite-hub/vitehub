import { writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { describe, expect, it } from "vitest"

import { tempRoot } from "./support/temp-root.ts"
import { createVercelWorkflowTransformPlugin } from "../src/internal/vite-build.ts"

async function loadHook(rootDir: string, mode?: "step"): Promise<(id: string) => Promise<unknown>> {
  const plugin = await createVercelWorkflowTransformPlugin(rootDir, undefined, undefined, mode)
  if (!plugin) throw new Error("@workflow/builders is not installed")
  const load = plugin.load
  if (typeof load !== "function") throw new TypeError("Expected the transform plugin to have a load hook.")
  return async id => await load.call({} as never, id, { attributes: {}, rawId: id })
}

describe("Vercel Workflow transform plugin", () => {
  it("creates a startable Workflow reference without replay globals", async () => {
    const rootDir = await tempRoot("vitehub-workflow-transform-", tmpdir())
    const workflow = join(rootDir, "welcome.mjs")
    await writeFile(workflow, `
      async function greet() {
        "use step"
        return "hello"
      }
      export async function welcome() {
        "use workflow"
        return await greet()
      }
    `)
    const load = await loadHook(rootDir, "step")

    const result = await load(workflow)
    expect(result).toMatchObject({ code: expect.stringContaining('welcome.workflowId = "workflow//./welcome//welcome"') })
    expect(result).not.toMatchObject({ code: expect.stringContaining("WORKFLOW_USE_STEP") })
    const loadWithDefaultMode = await loadHook(rootDir)
    expect(await loadWithDefaultMode(workflow)).toEqual(result)
  })

  it("transforms only files with Workflow code", async () => {
    const rootDir = await tempRoot("vitehub-workflow-transform-", tmpdir())
    const plain = join(rootDir, "plain.ts")
    const steps = join(rootDir, "steps.ts")
    await writeFile(plain, "export const value: number = 1\n")
    await writeFile(steps, "export async function sendEmail() {\n  \"use step\"\n  return 1\n}\n")
    const load = await loadHook(rootDir)

    await expect(load(plain)).resolves.toBeUndefined()
    await expect(load(steps)).resolves.toMatchObject({ code: expect.any(String), moduleType: "js" })
  })
})

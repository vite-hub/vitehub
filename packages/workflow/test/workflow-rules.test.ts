import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterAll, describe, expect, it } from "vitest"

import { writeProviderEntries } from "../src/internal/vite-build.ts"
import { checkWorkflowSource } from "../src/internal/workflow-rules.ts"

const destructuredStep = `import { defineWorkflow } from "@vite-hub/workflow"

export default defineWorkflow({
  async run(event, { do: run }) {
    return await run("charge", async () => 1)
  },
})
`

const dynamicLimit = `import { defineWorkflow } from "@vite-hub/workflow"

const limit = Number(process.env.LIMIT)

export default defineWorkflow({
  async run(event, step) {
    return await step.do("charge", { retries: { limit } }, async () => 1)
  },
})
`

const validWorkflow = `import { defineWorkflow } from "@vite-hub/workflow"

export default defineWorkflow({
  async run(event, step) {
    return await step.do("charge", { retries: { limit: 2 } }, async () => 1)
  },
})
`

function workflowWith(body: string, head = ""): string {
  return `import { defineWorkflow } from "@vite-hub/workflow"

${head}
export default defineWorkflow({
  async run(event, step) {
${body}
  },
})
`
}

const file = "/app/server/workflows/billing.ts"

const roots: string[] = []

afterAll(async () => {
  await Promise.all(roots.map(root => rm(root, { force: true, recursive: true })))
})

async function createProject(source: string) {
  const rootDir = await mkdtemp(join(tmpdir(), "vitehub-workflow-rules-"))
  roots.push(rootDir)
  await mkdir(join(rootDir, "server", "workflows"), { recursive: true })
  await writeFile(join(rootDir, "server", "workflows", "billing.ts"), source)
  return rootDir
}

describe("checkWorkflowSource", () => {
  it("rejects a destructured step", () => {
    expect(() => checkWorkflowSource(destructuredStep, "/app/server/workflows/billing.ts")).toThrow(expect.objectContaining({ code: "WORKFLOW_VERCEL_RUN_UNSUPPORTED" }))
  })
})

describe("checkWorkflowSource step use", () => {
  it.each([
    ["passes step to a function", workflowWith("    return await notify(step)", "declare function notify(step: unknown): Promise<void>")],
    ["passes step to a function in an enum initializer", workflowWith("    enum Status { Ready = Number(Boolean(step)) }")],
    ["saves step in a constructor parameter property", workflowWith("    class Holder { constructor(public saved = step) {} }")],
    ["saves step in a variable", workflowWith("    const s = step\n    return await s.do(\"charge\", async () => 1)")],
    ["reads a method without a call", workflowWith("    const run = step.do\n    return await run(\"charge\", async () => 1)")],
    ["calls a method by a computed key", workflowWith("    return await step[\"do\"](\"charge\", async () => 1)")],
  ])("rejects a run that %s", (_name, source) => {
    expect(() => checkWorkflowSource(source, file)).toThrow(expect.objectContaining({ code: "WORKFLOW_VERCEL_RUN_UNSUPPORTED", data: expect.objectContaining({ reason: expect.stringContaining("only to call its methods") }) }))
  })

  it("accepts step method calls and a property that is named step", () => {
    const source = workflowWith("    await step.sleep(\"pause\", \"1m\")\n    const row = { step: 1 }\n    return await step.do(\"charge\", async () => row.step)")
    expect(checkWorkflowSource(source, file).steps).toHaveLength(1)
  })

  it("accepts a type with a field that is named step", () => {
    const source = workflowWith("    let failure: { step: string, detail: string } | undefined\n    return await step.do(\"charge\", async () => 1)")
    expect(checkWorkflowSource(source, file).steps).toHaveLength(1)
  })

  it.each(["step as unknown", "step!", "step satisfies object"])("rejects `%s` saved in a variable", (expression) => {
    const source = workflowWith(`    const saved = ${expression}\n    return saved`)
    expect(() => checkWorkflowSource(source, file)).toThrow(expect.objectContaining({ code: "WORKFLOW_VERCEL_RUN_UNSUPPORTED" }))
  })
})

describe("checkWorkflowSource step options", () => {
  it.each([
    ["spreads into the options", "const shared = { timeout: \"1m\" }", "{ ...shared, retries: { limit: 2 } }", "Do not spread into the options"],
    ["spreads into retries", "const shared = { delay: \"1s\" }", "{ retries: { ...shared, limit: 2 } }", "Do not spread into `retries`"],
    ["passes options by name", "const options = { retries: { limit: 2 } }", "options", "object literal"],
    ["passes retries by name", "const retries = { limit: 2 }", "{ retries }", "`retries` of step.do"],
  ])("rejects a step that %s", (_name, head, options, message) => {
    const source = workflowWith(`    return await step.do("charge", ${options}, async () => 1)`, head)
    expect(() => checkWorkflowSource(source, file)).toThrow(expect.objectContaining({ code: "WORKFLOW_VERCEL_RUN_UNSUPPORTED", data: expect.objectContaining({ reason: expect.stringContaining(message) }) }))
  })

  it("reads the limit from literal options", () => {
    const source = workflowWith("    return await step.do(\"charge\", { timeout: \"1m\", retries: { limit: 5 } }, async () => 1)")
    expect(checkWorkflowSource(source, file).steps[0]?.maxRetries).toBe(5)
  })
})

describe("checkWorkflowSource captures", () => {
  it("leaves a module helper that a sibling block shadows in the module", () => {
    const source = workflowWith(`    if (event.payload) {
      const format = (value: unknown) => String(value)
      await step.do("local", async () => format(1))
    }
    return await step.do("module", async () => format(event.payload))`, "const format = (value: unknown) => JSON.stringify(value)")
    expect(checkWorkflowSource(source, file).steps.map(step => step.captured)).toEqual([["format"], ["event"]])
  })

  it("captures a run value that a default parameter reads when the function body declares the same name", () => {
    const source = workflowWith(`    return await step.do("read", async () => {
      const read = (value = event.payload) => {
        const event = { payload: 0 }
        return [value, event.payload]
      }
      return read()
    })`)
    expect(checkWorkflowSource(source, file).steps[0]?.captured).toEqual(["event"])
  })

  it("captures a run value that a later block declares again", () => {
    const source = workflowWith(`    const total = 1
    {
      const total = 2
      await step.do("inner", async () => total)
    }
    return await step.do("outer", async () => total)`)
    expect(checkWorkflowSource(source, file).steps.map(step => step.captured)).toEqual([["total"], ["total"]])
  })
})

describe("Workflow rules in the build", () => {
  for (const driver of ["cloudflare", "openworkflow", "vercel"] as const) {
    it(`fails the ${driver} build for a file that breaks a rule`, async () => {
      const rootDir = await createProject(dynamicLimit)
      await expect(writeProviderEntries(rootDir, { driver })).rejects.toMatchObject({ code: "WORKFLOW_VERCEL_RUN_UNSUPPORTED" })
    })
  }

  it("builds a valid file for every driver", async () => {
    const rootDir = await createProject(validWorkflow)
    for (const driver of ["cloudflare", "openworkflow", "vercel"] as const) {
      await expect(writeProviderEntries(rootDir, { driver })).resolves.toBeDefined()
    }
  })
})

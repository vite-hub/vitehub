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
  it("accepts a valid Workflow file", () => {
    expect(checkWorkflowSource(validWorkflow, "/app/server/workflows/billing.ts").steps).toHaveLength(1)
  })

  it("rejects a destructured step", () => {
    expect(() => checkWorkflowSource(destructuredStep, "/app/server/workflows/billing.ts")).toThrow(expect.objectContaining({ code: "WORKFLOW_VERCEL_RUN_UNSUPPORTED" }))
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

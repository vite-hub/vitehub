import { describe, expect, it } from "vitest"

import { runCodemod } from "../../src/index.ts"
import { planRenames } from "../../src/primitives/index.ts"

import { renames } from "@vite-hub/internal/renames"

import { scratchApps } from "./helpers.ts"

const createApp = scratchApps("workflow")

const workflow = [
  "import { defineWorkflow as define, startWorkflow } from \"vite-hub/workflow\"",
  "export const wait = (step) => step.sleep(\"local\", 1000)",
  "export const ignore = (define) => define({ run(event, step) { step.sleep(\"other\", 1000) } })",
  "export default define({",
  "  handler: oldHandler,",
  "  async run(event, workflowStep) {",
  "    await workflowStep.sleep(\"cool down\", 1000)",
  "    await workflowStep.sleep('later', 90000)",
  "    await workflowStep.sleep(\"fine\", \"1s\")",
  "    await workflowStep.sleep(\"dynamic\", event.payload.ms)",
  "    await workflowStep.do(\"send\", { timeout: 30000 }, async () => 1)",
  "    await workflowStep.waitForEvent(\"approval\", { timeout: 5000 })",
  "    const unrelated = (workflowStep) => workflowStep.sleep(\"shadow\", 1000)",
  "  },",
  "})",
  "",
].join("\n")

describe("primitives: workflow", () => {
  it("turns the number durations of the Workflow table into strings", async () => {
    const cwd = await createApp({ "server/workflows/a/index.ts": workflow, "server/other.ts": "export const wait = (step: { sleep: (a: string, b: number) => void }) => step.sleep(\"x\", 1000)\n" })
    const run = await runCodemod("primitives", { cwd, dryRun: true })
    const edit = run.result.edits.find(entry => entry.path === "server/workflows/a/index.ts")
    expect(edit?.after).toContain("workflowStep.sleep(\"cool down\", \"1s\")")
    expect(edit?.after).toContain("workflowStep.sleep('later', \"90s\")")
    expect(edit?.after).toContain("workflowStep.sleep(\"dynamic\", event.payload.ms)")
    expect(edit?.after).toContain("step.sleep(\"local\", 1000)")
    expect(edit?.after).toContain("step.sleep(\"other\", 1000)")
    expect(edit?.after).toContain("workflowStep.sleep(\"shadow\", 1000)")
    expect(edit?.after).toContain("{ timeout: \"30s\" }")
    expect(edit?.after).toContain("{ timeout: \"5s\" }")
    expect(run.result.edits).toHaveLength(1)
  })

  it("lists the removed names that it cannot rewrite", async () => {
    const cwd = await createApp({ "server/workflows/a/index.ts": workflow })
    const run = await runCodemod("primitives", { cwd, dryRun: true })
    const messages = run.result.followUps.map(followUp => followUp.message).join("\n")
    expect(messages).toContain("`startWorkflow` no longer exists")
    expect(messages).toContain("`defineWorkflow()` no longer reads `handler`")
  })

  it("lists renamed result fields without rewriting them", async () => {
    const cwd = await createApp({
      "server/api/runs.ts": [
        "import { useWorkflow } from \"vite-hub/workflow\"",
        "export const list = async () => {",
        "  const [error, page] = await useWorkflow(\"a\").list()",
        "  const unrelated = (page) => page.runs",
        "  return page?.runs",
        "}",
        "export const local = async (useWorkflow) => {",
        "  const [error, page] = await useWorkflow(\"a\").list()",
        "  return page.runs",
        "}",
        "export const read = async (id: string) => {",
        "  const [error, run] = await useWorkflow(\"a\").get(id)",
        "  return [run?.provider, run?.status, page.items]",
        "}",
        "",
      ].join("\n"),
    })
    const run = await runCodemod("primitives", { cwd, dryRun: true })
    expect(run.result.edits).toEqual([])
    expect(run.result.followUps.map(followUp => followUp.message)).toEqual([
      "The result of `useWorkflow()` no longer has `runs`. Read `items` instead.",
      "The result of `useWorkflow()` no longer has `provider`. Read `driver` instead.",
    ])
  })

  it("renames the Blob put option and lists the renamed result fields", () => {
    const code = [
      "import { blob } from \"vite-hub/blob\"",
      "export async function save() {",
      "  const [error, object] = await blob.put(\"a.txt\", \"a\", { customMetadata: { a: \"b\" } })",
      "  const [listError, page] = await blob.list()",
      "  return [object?.httpEtag, page?.blobs]",
      "}",
      "",
    ].join("\n")
    const planned = planRenames("server/utils/save.ts", code, renames)
    expect(planned?.after).toContain("{ metadata: { a: \"b\" } }")
    expect(planned?.followUps.map(followUp => followUp.message)).toEqual([
      "The result of `blob()` no longer has `httpEtag`. Read `etag` instead.",
      "The result of `blob()` no longer has `blobs`. Read `items` instead.",
    ])
  })
})

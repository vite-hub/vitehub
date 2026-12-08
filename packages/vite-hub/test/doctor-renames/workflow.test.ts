import { describe, expect, it, vi } from "vitest"
import { runRuleFixture } from "vite-doctor/testkit"

import { noRemovedApis } from "../../src/doctor/rules/integrations.ts"
import { codes, doctorTestTimeout, lines } from "../doctor-helpers.ts"

vi.setConfig({ testTimeout: doctorTestTimeout })

describe("vitehub/no-removed-apis: workflow", () => {
  it("reports the removed Workflow functions, imported or auto-imported", async () => {
    expect(await codes(noRemovedApis, {
      "server/api/imported.ts": lines(
        "import { cancelWorkflow, getWorkflowRun, startWorkflow } from \"vite-hub/workflow\"",
        "export const run = () => startWorkflow(\"onboard\", {})",
        "export const cancel = () => cancelWorkflow(\"onboard\", \"run-1\")",
        "export const get = () => getWorkflowRun(\"onboard\", \"run-1\")",
      ),
      "server/api/auto.ts": lines(
        "export const resume = () => resumeWorkflow(\"token\", {})",
        "export const defer = () => deferWorkflow(\"onboard\", {})",
        "export const signal = createSignal(\"approved\")",
      ),
    })).toEqual(Array(6).fill("VHUB0033"))
  })

  it("reports removed defineWorkflow keys and context.sleep", async () => {
    expect(await codes(noRemovedApis, {
      "server/workflows/onboard/index.ts": lines(
        "import { defineWorkflow } from \"vite-hub/workflow\"",
        "export default defineWorkflow({",
        "  native: { vercel: true },",
        "  async handler(context) {",
        "    await context.sleep(\"1 day\")",
        "  },",
        "})",
      ),
    })).toEqual(Array(3).fill("VHUB0033"))
  })

  it("reports number durations of the Workflow rename table", async () => {
    const files = {
      "server/workflows/onboard/index.ts": lines(
        "import { defineWorkflow as define } from \"vite-hub/workflow\"",
        "export const wait = (step) => step.sleep(\"local\", 2000)",
        "export const ignore = (define) => define({ run(event, step) { step.sleep(\"other\", 2000) } })",
        "export default define({",
        "  async run(event, workflowStep) {",
        "    await workflowStep.sleep(\"cool down\", 1000)",
        "    await workflowStep.sleep(\"later\", 90000)",
        "    await workflowStep.sleep(\"fine\", \"1s\")",
        "    await workflowStep.do(\"send\", { timeout: 30000 }, async () => 1)",
        "    await workflowStep.waitForEvent(\"ready\", { timeout: 5000 })",
        "    const unrelated = (workflowStep) => workflowStep.sleep(\"shadow\", 2000)",
        "  },",
        "})",
      ),
      "server/utils/other.ts": "export const wait = (step: { sleep: (name: string, ms: number) => void }) => step.sleep(\"x\", 1000)\n",
    }
    expect(await codes(noRemovedApis, files)).toEqual(Array(4).fill("VHUB0033"))
    const result = await runRuleFixture({ rule: noRemovedApis, framework: "vite", files })
    const text = JSON.stringify(result.diagnostics)
    expect(text).toContain("Write `\\\"1s\\\"` instead of `1000`")
    expect(text).toContain("Write `\\\"90s\\\"` instead of `90000`")
    expect(text).toContain("Write `\\\"30s\\\"` instead of `30000`")
    expect(text).toContain("Write `\\\"5s\\\"` instead of `5000`")
  })

  it("reports renamed result fields of the Workflow rename table", async () => {
    const files = {
      "server/api/runs.ts": lines(
        "import { useWorkflow } from \"vite-hub/workflow\"",
        "export const list = async () => {",
        "  const [error, page] = await useWorkflow(\"onboard\").list()",
        "  const unrelated = (page) => page.runs",
        "  return page?.runs",
        "}",
        "export const read = async (id: string) => {",
        "  const [error, run] = await useWorkflow(\"onboard\").get(id)",
        "  return run?.provider",
        "}",
      ),
      "server/api/other.ts": lines(
        "import { useWorkflow } from \"vite-hub/workflow\"",
        "export const ok = async (page: { runs: string[] }) => page.runs",
        "export const fine = async () => {",
        "  const [error, page] = await useWorkflow(\"onboard\").list()",
        "  return page?.items",
        "}",
      ),
    }
    expect(await codes(noRemovedApis, files)).toEqual(["VHUB0033", "VHUB0033"])
    const text = JSON.stringify((await runRuleFixture({ rule: noRemovedApis, framework: "vite", files })).diagnostics)
    expect(text).toContain("Read `items` instead of `runs`")
    expect(text).toContain("Read `driver` instead of `provider`")
  })

  it("accepts the current Workflow API", async () => {
    expect(await codes(noRemovedApis, {
      "server/workflows/onboard/index.ts": lines(
        "import { defineWorkflow } from \"vite-hub/workflow\"",
        "export default defineWorkflow({",
        "  async run(event, step) {",
        "    await step.sleep(\"cool down\", \"1 day\")",
        "    return await step.do(\"load\", async () => event.payload)",
        "  },",
        "})",
      ),
      "server/api/start.ts": "import { useWorkflow } from \"vite-hub/workflow\"\nexport const start = () => useWorkflow(\"onboard\").start({})\n",
    })).toEqual([])
  })
})

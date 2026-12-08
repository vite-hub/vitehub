import { describe, expect, it } from "vitest"

import { runCodemod } from "../../src/index.ts"
import { planRenames } from "../../src/primitives/index.ts"

import type { RenameRow } from "@vite-hub/internal/renames"

import { scratchApps } from "./helpers.ts"

const createApp = scratchApps("engine")

describe("primitives: engine", () => {
  it("does nothing for an app that is already current", async () => {
    const cwd = await createApp({ "server/a.ts": "import { useWorkflow } from \"vite-hub/workflow\"\nexport const start = () => useWorkflow(\"a\").start({})\n" })
    const run = await runCodemod("primitives", { cwd, dryRun: true })
    expect(run.result.edits).toEqual([])
    expect(run.result.followUps).toEqual([])
  })

  it("renames options and rewrites option durations of other tables", () => {
    const rows: RenameRow[] = [
      { kind: "renamed-option", module: "queue", call: "defineQueue", from: "handler", to: "run" },
      { kind: "number-duration", module: "queue", call: "queue.send", argument: 1, option: "delay", unit: "s" },
    ]
    const code = [
      "import { defineQueue } from \"@vite-hub/queue\"",
      "export default defineQueue({ handler })",
      "export default defineQueue({ handler: async () => {} })",
      "queue.send(body, { delay: 90 })",
      "",
    ].join("\n")
    expect(planRenames("a.ts", code, rows)?.after).toBe([
      "import { defineQueue } from \"@vite-hub/queue\"",
      "export default defineQueue({ run: handler })",
      "export default defineQueue({ run: async () => {} })",
      "queue.send(body, { delay: \"90s\" })",
      "",
    ].join("\n"))
  })

  it("rewrites option durations of an imported function call", () => {
    const rows: RenameRow[] = [
      { kind: "number-duration", module: "database", call: "withIdempotency", argument: 2, option: "ttl", unit: "s" },
    ]
    const code = [
      "import { withIdempotency } from \"vite-hub/database\"",
      "await withIdempotency(key, run, { ttl: 3600 })",
      "await other(key, run, { ttl: 3600 })",
      "",
    ].join("\n")
    expect(planRenames("a.ts", code, rows)?.after).toBe([
      "import { withIdempotency } from \"vite-hub/database\"",
      "await withIdempotency(key, run, { ttl: \"1h\" })",
      "await other(key, run, { ttl: 3600 })",
      "",
    ].join("\n"))
  })
})

import { describe, expect, it } from "vitest"

import { planRenames, primitives } from "../../src/primitives/index.ts"
import { createApp } from "../support/temp.ts"

import type { RenameRow } from "@vite-hub/internal/renames"

import { runPrimitives } from "./helpers.ts"

describe("primitives: engine", () => {
  it("does nothing for an app that is already current", async () => {
    const run = await runPrimitives({ "server/a.ts": "import { useWorkflow } from \"vite-hub/workflow\"\nexport const start = () => useWorkflow(\"a\").start({})\n" })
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

  it.each(["hand\\u006cer", "hand\\ler", "hand\\\nler"])("matches escaped option key %j", (key) => {
    const code = 'import { defineQueue } from "vite-hub/queue"\ndefineQueue({ "' + key + '": fn })\n'
    const result = planRenames("queue.ts", code, [
      { kind: "renamed-option", module: "queue", call: "defineQueue", from: "handler", to: "run" },
    ])
    expect(result?.after).toContain("defineQueue({ run: fn })")
  })

  it("handles custom rows with aliased imports, non-actionable rows, and removed-export ordering", () => {
    const nonActionable: RenameRow[] = [
      { kind: "tuple-result", module: "auth/server", use: "checkCaller" },
      { kind: "note", module: "auth/server", was: "old", now: "new" },
    ]
    expect(planRenames("a.ts", 'import { checkCaller } from "vite-hub/auth/server"\nexport const go = checkCaller\n', nonActionable)).toBeUndefined()

    const customRows: RenameRow[] = [
      { kind: "removed-export", module: "workflow", name: "firstExport", fix: "Use replacement A." },
      { kind: "removed-export", module: "workflow", name: "secondExport", fix: "Use replacement B." },
      { kind: "renamed-option", module: "queue", call: "defineQueue", from: "handler", to: "run" },
      { kind: "number-duration", module: "database", call: "withIdempotency", argument: 2, option: "ttl", unit: "s" },
    ]
    const code = [
      'import { secondExport, firstExport as a, firstExport as b } from "vite-hub/workflow"',
      'import { defineQueue as q } from "vite-hub/queue"',
      'import { withIdempotency as idemp } from "vite-hub/database"',
      "export const qDef = q({ handler: async () => {} })",
      "export const run = () => idemp(k, fn, { ttl: 120 })",
      "export const refs = [secondExport, a, b]",
      "",
    ].join("\n")
    const result = planRenames("multi.ts", code, customRows)
    expect(result?.after).toContain("q({ run: async () => {} })")
    expect(result?.after).toContain('idemp(k, fn, { ttl: "2m" })')
    expect(result?.followUps.map(followUp => followUp.message)).toEqual([
      "`firstExport` no longer exists in `vite-hub/workflow`. Use replacement A.",
      "`secondExport` no longer exists in `vite-hub/workflow`. Use replacement B.",
    ])
  })

  it("keeps deterministic sorted order across parallel plan and detect scans", async () => {
    const files: Record<string, string> = {
      "package.json": JSON.stringify({ dependencies: { "vite-hub": "^0.19.0" } }),
    }
    for (let index = 0; index < 40; index++) {
      files[`src/clean-${String(index).padStart(2, "0")}.ts`] = `import { checkCaller } from "vite-hub/auth/server"\nexport const c${index} = checkCaller\n`
    }
    files["src/z-02.ts"] = 'import { webhook } from "vite-hub/channels/adapters"\nexport const b = webhook({ ackTimeoutMs: 2000 })\n'
    files["src/z-01.ts"] = 'import { webhook } from "vite-hub/channels/adapters"\nexport const a = webhook({ ackTimeoutMs: 1000 })\n'
    const cwd = await createApp(files)

    const detection = await primitives.detect({ cwd })
    expect(detection).toEqual({ reason: "src/z-01.ts uses a primitive API that needs migration" })

    const run = await primitives.run({ cwd })
    expect(run.edits.map(edit => edit.path)).toEqual(["src/z-01.ts", "src/z-02.ts"])
  })
})

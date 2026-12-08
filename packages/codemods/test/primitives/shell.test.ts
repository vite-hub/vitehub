import { describe, expect, it } from "vitest"

import { runCodemod } from "../../src/index.ts"

import { scratchApps } from "./helpers.ts"

const createApp = scratchApps("shell")

describe("primitives: shell", () => {
  it("applies the Shell table", async () => {
    const cwd = await createApp({
      "server/api/search.ts": [
        "import { createShellRuntime } from \"vite-hub/shell\"",
        "export const shell = (driver) => createShellRuntime({ driver })",
        "",
      ].join("\n"),
    })
    const run = await runCodemod("primitives", { cwd, dryRun: true })
    const messages = run.result.followUps.map(followUp => followUp.message).join("\n")
    expect(messages).toContain("`createShellRuntime` no longer exists in `vite-hub/shell`")
    expect(messages).toContain("`dispose()` is `close()`")
  })
})

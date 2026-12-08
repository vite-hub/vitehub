import { describe, expect, it } from "vitest"

import { runCodemod } from "../../src/index.ts"

import { scratchApps } from "./helpers.ts"

const createApp = scratchApps("email")

describe("primitives: email", () => {
  it("applies the Email table", async () => {
    const cwd = await createApp({
      "server/api/outbox.ts": [
        "import { emailOutboxRuntimeId } from \"vite-hub/email\"",
        "import { listEmailOutbox } from \"@vite-hub/email/runtime/console\"",
        "export const captured = () => listEmailOutbox(emailOutboxRuntimeId)",
        "",
      ].join("\n"),
    })
    const run = await runCodemod("primitives", { cwd, dryRun: true })
    expect(run.result.followUps.map(followUp => followUp.message).join("\n")).toContain("`emailOutboxRuntimeId` no longer exists in `vite-hub/email`. Import `emailOutboxRuntimeId` from `@vite-hub/email/runtime/console`")
  })
})

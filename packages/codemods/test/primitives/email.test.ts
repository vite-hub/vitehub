import { describe, expect, it } from "vitest"

import { runPrimitives } from "./helpers.ts"

describe("primitives: email", () => {
  it("applies the Email table", async () => {
    const run = await runPrimitives({
      "server/api/outbox.ts": [
        "import { emailOutboxRuntimeId } from \"vite-hub/email\"",
        "import { listEmailOutbox } from \"@vite-hub/email/runtime/console\"",
        "export const captured = () => listEmailOutbox(emailOutboxRuntimeId)",
        "",
      ].join("\n"),
    })
    expect(run.result.followUps.map(followUp => followUp.message).join("\n")).toContain("`emailOutboxRuntimeId` no longer exists in `vite-hub/email`. Import `emailOutboxRuntimeId` from `@vite-hub/email/runtime/console`")
  })
})

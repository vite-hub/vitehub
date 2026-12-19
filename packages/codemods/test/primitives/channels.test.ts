import { expect, it } from "vitest"

import { runPrimitives } from "./helpers.ts"

it("migrates webhook timeouts from the public adapter import in one run", async () => {
  const run = await runPrimitives({
    "server/channels/hooks.ts": [
      'import { webhook as hook } from "vite-hub/channels/adapters"',
      "hook({ ackTimeoutMs: 2000 })",
      "hook({ ackTimeoutMs: false })",
      "hook({ ackTimeout: 250 })",
      "",
    ].join("\n"),
  })
  expect(run.result.edits).toHaveLength(1)
  expect(run.result.edits[0]?.after).toContain([
    'hook({ ackTimeout: "2s" })',
    "hook({ ackTimeout: false })",
    'hook({ ackTimeout: "250ms" })',
  ].join("\n"))
})

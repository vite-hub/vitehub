import { expect, it } from "vitest"

import { planRenames } from "../../src/primitives/index.ts"

import { renames } from "@vite-hub/internal/renames"

it("updates the Queue error code without rewriting fields on send, batch, or stats results", () => {
  const code = [
    'import { useQueue } from "vite-hub/queue"',
    'const [error, sent] = await useQueue("welcome").send({})',
    'const [, batch] = await useQueue("welcome").sendBatch([{ payload: {} }])',
    'const [, stats] = await useQueue("welcome").stats()',
    'if (error?.code === "QUEUE_UNSUPPORTED_OPTION") console.log(sent?.provider, batch?.provider, stats?.provider)',
    "",
  ].join("\n")
  const plan = planRenames("server/utils/queue.ts", code, renames)
  expect(plan?.after).toBe(code.replace("QUEUE_UNSUPPORTED_OPTION", "QUEUE_OPERATION_UNSUPPORTED"))
  expect(plan?.followUps).toEqual([])
})

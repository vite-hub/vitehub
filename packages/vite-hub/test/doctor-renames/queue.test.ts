import { describe, expect, it, vi } from "vitest"

import { noRemovedApis } from "../../src/doctor/rules/integrations.ts"
import { codes, doctorTestTimeout, lines } from "../doctor-helpers.ts"

vi.setConfig({ testTimeout: doctorTestTimeout })

describe("vitehub/no-removed-apis: queue", () => {
  it("reports the removed Queue functions, imported or auto-imported", async () => {
    expect(await codes(noRemovedApis, {
      "server/api/imported.ts": lines(
        "import { createQueueClient, dynamicQueue, sendQueue } from \"vite-hub/queue\"",
        "export const send = () => sendQueue(\"welcome\", {})",
        "export const dynamic = () => dynamicQueue.send(\"welcome\", {})",
        "export const client = () => createQueueClient({ driver: \"local\" })",
      ),
      "server/api/auto.ts": lines(
        "export const send = () => sendQueue(\"welcome\", {})",
        "export const defer = () => deferQueue(\"welcome\", {})",
      ),
    })).toEqual(Array(5).fill("VHUB0033"))
  })

  it("reports the folded error code without suggesting driver fields on Queue results", async () => {
    expect(await codes(noRemovedApis, {
      "server/api/send.ts": lines(
        "import { useQueue } from \"vite-hub/queue\"",
        "export default async () => {",
        "  const [error, sent] = await useQueue(\"welcome\").send({})",
        "  const [, batch] = await useQueue(\"welcome\").sendBatch([{ payload: {} }])",
        "  const [, stats] = await useQueue(\"welcome\").stats()",
        "  if (error?.code === \"QUEUE_UNSUPPORTED_OPTION\") return [sent?.provider, batch?.provider, stats?.provider]",
        "}",
      ),
    })).toEqual(["VHUB0033"])
  })
})

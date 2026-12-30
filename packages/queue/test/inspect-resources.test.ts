import { writeFile } from "node:fs/promises"
import { join } from "node:path"

import { describe, expect, it } from "vitest"

import { inspectQueueResources } from "../src/inspect.ts"
import { getCloudflareQueueName } from "../src/internal/cloudflare-resource-name.ts"
import { tempDir } from "./support/temp.ts"

describe("Queue resource inspection", () => {
  it("lists the Cloudflare Queue that each Definition binds by name", async () => {
    const rootDir = await tempDir("vitehub-queue-resources-")
    await writeFile(join(rootDir, "welcome.queue.ts"), "export default null\n", "utf8")

    expect(inspectQueueResources({ namePrefix: "preview-", projectRoot: rootDir, rootDir })).toEqual([{
      binding: expect.any(String),
      definition: "welcome",
      host: "cloudflare",
      kind: "cloudflare-queue",
      name: getCloudflareQueueName("welcome", "preview-"),
      owner: "queue",
      source: "name",
    }])
  })
})

import { describe, it } from "vitest"

import { expectDocsMatrix } from "../../../internal/test-utils/conformance.ts"
import { cloudflareTaskCapabilities, containerTaskCapabilities, localTaskCapabilities, vercelTaskCapabilities } from "../../src/task/capabilities.ts"

const tasksPage = new URL("../../../../docs/content/docs/sandbox/tasks.md", import.meta.url)

function taskFlags({ reuse, warmStart }: typeof vercelTaskCapabilities) {
  return { reuse, warmStart }
}

describe("sandbox task capability table", () => {
  it("matches the flags of every driver", async () => {
    await expectDocsMatrix(tasksPage, {
      Cloudflare: taskFlags(cloudflareTaskCapabilities),
      Container: taskFlags(containerTaskCapabilities),
      "Host process": taskFlags(localTaskCapabilities),
      Vercel: taskFlags(vercelTaskCapabilities),
    })
  })
})

import fc from "fast-check"
import { afterEach, expect, it, vi } from "vitest"

import { hostilePath, propertyRuns } from "../../internal/test-utils/property.ts"
import { createWorkspace } from "../src/core/workspace.ts"
import { createVercelBlobWorkspaceStore } from "../src/providers/vercel/blob-store.ts"

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

it("lists only descendants of the requested directory on Vercel Blob, as in Memory (#6976)", async () => {
  vi.stubEnv("BLOB_STORE_ID", "test-store")
  const segments = fc.array(hostilePath.map(name => `d${encodeURIComponent(name)}`), { minLength: 1, maxLength: 5 })
  await fc.assert(fc.asyncProperty(segments, async (parts) => {
    const directory = parts.join("/")
    const files = [
      `${directory}/start.md`,
      `${directory}/guides/intro.md`,
      `${directory}/guides/more/setup.md`,
      `${directory}/drafts/skip.md`,
      `${directory}-old/archive.md`,
    ]
    const keys = files.map(path => `_vitehub/workspaces/test/docs/files/${path}`)
    vi.stubGlobal("__vitehubWorkspaceImportVercelBlobPeer", async () => ({
      async list({ prefix }: { prefix: string }) {
        return { blobs: keys.filter(key => key.startsWith(prefix)).map(pathname => ({ pathname })) }
      },
    }))
    const store = createVercelBlobWorkspaceStore({ driver: "vercel", prefix: "test" }, "docs")
    const vercel = createWorkspace({ name: "docs", store })
    const memory = createWorkspace({ name: "docs", store: { driver: "memory" } })
    for (const path of files) await memory.writeFile(path, "content")

    for (const recursive of [true, false]) {
      const options = { recursive, exclude: [`${directory}/drafts`] }
      const expected = await memory.list(directory, options)
      const actual = await vercel.list(directory, options)
      expect(actual.map(({ path, type }) => [path, type])).toEqual(expected.map(({ path, type }) => [path, type]))
    }
  }), propertyRuns())
})

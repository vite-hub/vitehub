import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, describe, expect, it } from "vitest"

import { createWorkspaceTools } from "../src/ai.ts"
import { defineWorkspace } from "../src/core/define.ts"
import { registerWorkspace, resetWorkspaceRegistry } from "../src/core/registry.ts"
import { useWorkspace } from "../src/core/use-tools.ts"
import { createWorkspace } from "../src/core/workspace.ts"

import type { WorkspaceDefinitionInput } from "../src/core/types.ts"

const roots: string[] = []

afterEach(async () => {
  resetWorkspaceRegistry()
  await Promise.all(roots.splice(0).map(root => rm(root, { force: true, recursive: true })))
})

const old = "old post"
const draft = "a draft that is longer than twenty bytes"

async function definition(driver: "memory" | "local"): Promise<WorkspaceDefinitionInput> {
  const root = await mkdtemp(join(tmpdir(), "vitehub-copy-refused-"))
  roots.push(root)
  return defineWorkspace({
    rules: { "published/**": { maxBytes: 20 } },
    store: driver === "local" ? { driver, root, locks: "process" } : { driver },
  })
}

async function createFs(driver: "memory" | "local") {
  registerWorkspace("copy-refused", await definition(driver))
  return useWorkspace("copy-refused", { mode: "write" }).fs
}

describe.each(["memory", "local"] as const)("%s Workspace refused overwrite", (driver) => {
  it.each(["copyPath", "movePath"] as const)("%s keeps the old destination file", async (operation) => {
    const fs = await createFs(driver)
    await fs.writeFile("published/post.md", old)
    await fs.writeFile("drafts/post.md", draft)

    await expect(fs[operation]("drafts/post.md", "published/post.md", { overwrite: true })).rejects.toThrow()

    await expect(fs.readFile("published/post.md")).resolves.toBe(old)
    await expect(fs.readFile("drafts/post.md")).resolves.toBe(draft)
  })

  it.each(["copyPath", "movePath"] as const)("%s restores the old destination directory", async (operation) => {
    const fs = await createFs(driver)
    await fs.writeFile("published/site/a.md", "old a")
    await fs.writeFile("published/site/keep.md", "old keep")
    await fs.writeFile("drafts/site/a.md", "new a")
    await fs.writeFile("drafts/site/b.md", draft)

    await expect(fs[operation]("drafts/site", "published/site", { overwrite: true })).rejects.toThrow()

    expect((await fs.list("published/site")).map(entry => entry.path).sort()).toEqual(["published/site/a.md", "published/site/keep.md"])
    await expect(fs.readFile("published/site/a.md")).resolves.toBe("old a")
    await expect(fs.readFile("published/site/keep.md")).resolves.toBe("old keep")
    await expect(fs.readFile("drafts/site/b.md")).resolves.toBe(draft)
  })

  it("restores a directory that a refused file would replace", async () => {
    const fs = await createFs(driver)
    await fs.writeFile("published/post/index.md", old)
    await fs.writeFile("drafts/post.md", draft)

    await expect(fs.copyPath("drafts/post.md", "published/post", { overwrite: true })).rejects.toThrow()

    await expect(fs.readFile("published/post/index.md")).resolves.toBe(old)
  })

  it("replaces a directory with exactly the source tree", async () => {
    const fs = await createFs(driver)
    await fs.writeFile("published/site/a.md", "old a")
    await fs.writeFile("published/site/stale/old.md", "stale")
    await fs.writeFile("drafts/site/a.md", "new a")
    await fs.writeFile("drafts/site/nested/b.md", "new b")

    await fs.copyPath("drafts/site", "published/site", { overwrite: true })

    expect((await fs.list("published/site", { recursive: true })).filter(entry => entry.type === "file").map(entry => entry.path).sort())
      .toEqual(["published/site/a.md", "published/site/nested/b.md"])
    await expect(fs.exists("published/site/stale")).resolves.toBe(false)
    await expect(fs.readFile("published/site/a.md")).resolves.toBe("new a")
  })

  it("movePath tool keeps the old destination file", async () => {
    const workspace = createWorkspace(registerWorkspace("copy-refused-tool", await definition(driver)))
    await workspace.writeFile("published/post.md", old)
    await workspace.writeFile("drafts/post.md", draft)
    const tools = createWorkspaceTools(workspace, { operations: { write: true } })

    await expect(tools.movePath.execute!({ from: "drafts/post.md", overwrite: true, to: "published/post.md" }, { toolCallId: "test", messages: [] } as never)).rejects.toThrow()

    await expect(workspace.readFile("published/post.md")).resolves.toBe(old)
    await expect(workspace.readFile("drafts/post.md")).resolves.toBe(draft)
  })
})

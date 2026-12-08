import { mkdtemp, readlink, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, describe, expect, it } from "vitest"

import { createWorkspaceTools } from "../src/ai.ts"
import { defineWorkspace } from "../src/core/define.ts"
import { registerWorkspacePlugin } from "../src/core/plugins.ts"
import { registerWorkspace, resetWorkspaceRegistry } from "../src/core/registry.ts"
import { useWorkspaceFacade } from "../src/core/use-tools.ts"
import { createWorkspace } from "../src/core/workspace.ts"

import type { WorkspaceDefinitionInput } from "../src/core/types.ts"

const roots: string[] = []

afterEach(async () => {
  resetWorkspaceRegistry()
  await Promise.all(roots.splice(0).map(root => rm(root, { force: true, recursive: true })))
})

const old = "old post"
const draft = "a draft that is longer than twenty bytes"

function deferred<T = void>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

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
  return useWorkspaceFacade("copy-refused", { mode: "write" }).fs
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

  it("replaces a file with a directory", async () => {
    const fs = await createFs(driver)
    await fs.writeFile("published/site", old)
    await fs.writeFile("drafts/site/nested/a.md", "new a")

    await fs.copyPath("drafts/site", "published/site", { overwrite: true })

    await expect(fs.readFile("published/site/nested/a.md")).resolves.toBe("new a")
  })

  it("checks incoming tree writes as creates after removal", async () => {
    const fs = await createFs(driver)
    await fs.writeFile("published/site/a.md", old)
    await fs.writeFile("drafts/site/a.md", "new a")
    const unregister = registerWorkspacePlugin("copy-refused", { id: "create-only", rules: { "published/site/a.md": { write: "create" } } })
    try {
      await fs.copyPath("drafts/site", "published/site", { overwrite: true })
      await expect(fs.readFile("published/site/a.md")).resolves.toBe("new a")
    }
    finally { unregister() }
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

it("keeps metadata and unlisted symlinks after a refused Local replacement", async () => {
  const fs = await createFs("local")
  const link = join(roots.at(-1)!, "published/site/link")
  await fs.writeFile("published/site/a.md", old, { metadata: { title: "Original" } })
  await symlink("a.md", link)
  await fs.writeFile("drafts/site/b.md", draft)

  await expect(fs.copyPath("drafts/site", "published/site", { overwrite: true })).rejects.toThrow()

  expect((await fs.stat("published/site/a.md")).metadata).toEqual({ title: "Original" })
  await expect(readlink(link)).resolves.toBe("a.md")
})

it("restores the original Local tree when the Store refuses the prepared write", async () => {
  const fs = await createFs("local")
  const root = roots.at(-1)!
  const link = join(root, "published/site/link")
  const temp = join(root, ".vitehub/tmp")
  await fs.writeFile("published/site/a.md", old, { metadata: { title: "Original" } })
  await symlink("a.md", link)
  await fs.writeFile("drafts/site/b.md", "replacement")
  await rm(temp, { recursive: true })
  await writeFile(temp, "obstruct the Store's temporary directory")

  await expect(fs.copyPath("drafts/site", "published/site", { overwrite: true })).rejects.toThrow()

  await expect(fs.readFile("published/site/a.md")).resolves.toBe(old)
  expect((await fs.stat("published/site/a.md")).metadata).toEqual({ title: "Original" })
  await expect(readlink(link)).resolves.toBe("a.md")
  await expect(fs.exists("published/site/b.md")).resolves.toBe(false)
})

it("does not replay the destination through write policy or leave a pending write", async () => {
  const entered = deferred()
  const release = deferred()
  let copying = false
  registerWorkspace("copy-refused", defineWorkspace({
    hooks: { "write:before": async ({ path }) => {
      if (copying && path === "published/site/a.md") {
        entered.resolve()
        await release.promise
      }
    } },
    rules: { "published/**": { maxBytes: 20 } },
    store: { driver: "memory" },
  }))
  const fs = useWorkspaceFacade("copy-refused", { mode: "write" }).fs
  await fs.writeFile("published/site/a.md", old)
  await fs.writeFile("published/site/archive.md", "old archive")
  const unregister = registerWorkspacePlugin("copy-refused", { id: "update-only", rules: { "published/site/archive.md": { write: "update" } } })
  await fs.writeFile("drafts/site/a.md", "new a")
  await fs.writeFile("drafts/site/b.md", draft)
  copying = true

  const rejected = expect(fs.copyPath("drafts/site", "published/site", { overwrite: true })).rejects.toThrow("limits writes to 20 bytes")
  await entered.promise
  try {
    await expect(fs.readFile("published/site/a.md")).resolves.toBe(old)
  }
  finally {
    release.resolve()
    try { await rejected }
    finally { unregister() }
  }
  await expect(fs.readFile("published/site/a.md")).resolves.toBe(old)
  await expect(fs.readFile("published/site/archive.md")).resolves.toBe("old archive")
})

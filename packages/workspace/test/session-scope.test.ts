import { describe, expect, it, vi } from "vitest"

import * as workspacePath from "../src/core/path.ts"
import { createWorkspace } from "../src/core/workspace.ts"
import { defineWorkspace } from "../src/index.ts"
import { checkGlobCwd, globCwdPaths } from "./glob-cwd-checks.ts"

describe("workspace session scope", () => {
  it("enforces scoped basic session reads, lists, searches, writes, and commits", async () => {
    const workspace = createWorkspace({
      ...defineWorkspace({ store: { driver: "memory" } }),
      name: "docs",
    })
    await workspace.writeFile("public/README.md", "needle public\n")
    await workspace.writeFile("private/README.md", "needle private\n")
    await workspace.snapshot({ name: "baseline" })

    const session = await workspace.startSession({ paths: ["public"] })

    await expect(session.readFile("public/README.md")).resolves.toBe("needle public\n")
    await expect(session.readFile("private/README.md")).rejects.toThrow("does not exist")
    expect((await session.list("", { recursive: true })).map(entry => entry.path)).toEqual([
      "public",
      "public/README.md",
    ])
    expect((await session.glob("**/*.md")).map(entry => entry.path)).toEqual(["public/README.md"])
    expect((await session.search({ cwd: ".", pattern: "needle" })).map(hit => hit.path)).toEqual(["public/README.md"])
    await expect(session.writeFile("private/new.md", "nope")).rejects.toThrow("outside the session scope")

    await session.writeFile("public/new.md", "ok")
    await workspace.writeFile("private/pending.md", "direct change")
    expect((await session.diff()).entries.map(entry => entry.path)).toEqual(["public/new.md"])
    await expect(session.commit()).rejects.toThrow("outside the session scope")
  })

  it("keeps literal path boundaries when a selection is reused and changed", async () => {
    const workspace = createWorkspace({ name: "docs", store: { driver: "memory" } })
    const allowed = ["a/b/doc.md", "a/b/deep/note.md", "a/[x]/子.md"]
    const hidden = ["a/b-extra/doc.md", "a/[x]/子.md.bak", "a/x/子.md"]
    for (const path of [...allowed, ...hidden]) await workspace.writeFile(path, "needle")
    await workspace.snapshot({ name: "baseline" })

    const paths = ["a/b", "a/b/deep", "a/b", "a/[x]/子.md"]
    const session = await workspace.startSession({ paths })
    paths.splice(0, paths.length, "a/x")
    const other = await workspace.startSession({ paths })
    const listed = await session.list("", { recursive: true })
    expect(listed.map(entry => entry.path).sort()).toEqual([...allowed, "a", "a/b", "a/b/deep", "a/[x]"].sort())
    expect((await session.search({ pattern: "needle", cwd: "a" })).map(hit => hit.path).sort()).toEqual(allowed.sort())
    await expect(other.readFile("a/x/子.md")).resolves.toBe("needle")
    await expect(other.readFile("a/b/doc.md")).rejects.toThrow("does not exist")
    for (const path of hidden) {
      await expect(session.readFile(path)).rejects.toThrow("does not exist")
      await expect(session.writeFile(path, "outside")).rejects.toThrow("outside the session scope")
    }
    await expect(session.writeFile("a", "parent")).rejects.toThrow("outside the session scope")
    await session.writeFile("a/b/new.md", "ok")
    await session.commit()
    await expect(workspace.readFile("a/b/new.md")).resolves.toBe("ok")
    await other.close()
    await session.close()
  })

  it("allows scoped file sessions to create missing parent directories", async () => {
    const workspace = createWorkspace({
      ...defineWorkspace({ store: { driver: "memory" } }),
      name: "docs",
    })
    await workspace.snapshot({ name: "baseline" })

    const session = await workspace.startSession({ paths: ["reports/out.txt"] })
    await session.writeFile("reports/out.txt", "ok")

    expect((await session.diff()).entries.map(entry => entry.path)).toEqual(["reports", "reports/out.txt"])
    await session.commit()
    await expect(workspace.readFile("reports/out.txt")).resolves.toBe("ok")
  })

  it("skips file digests outside the requested directory in a basic session glob", async () => {
    const workspace = createWorkspace({ name: "docs", store: { driver: "memory" } })
    const session = await workspace.startSession()
    await session.writeFile("docs/guide.md", "guide")
    await session.writeFile("docs-other/guide.md", "sibling")
    await session.writeFile("root.md", "root")
    const hash = vi.spyOn(workspacePath, "sha256")
    try {
      expect(await session.glob("*.md", { cwd: "docs" })).toMatchObject([{ path: "docs/guide.md", digest: expect.any(String) }])
      expect(hash.mock.calls).toEqual([["guide"]])
    }
    finally {
      hash.mockRestore()
      await session.close()
    }
  })

  it("matches relative patterns in the session overlay and keeps session-only directories visible", async () => {
    const workspace = createWorkspace({ name: "docs", store: { driver: "memory" } })
    const session = await workspace.startSession({ writeBack: false })
    for (const path of globCwdPaths) await session.writeFile(path, path)
    await checkGlobCwd(session)
    await session.writeFile(".vitehub/runtime.json", "{}")
    expect((await session.glob("*.json", { cwd: ".vitehub" })).map(entry => entry.path)).toEqual([".vitehub/runtime.json"])
    await session.close()
  })

  it("honors a zero search limit in basic sessions", async () => {
    const workspace = createWorkspace({
      ...defineWorkspace({ store: { driver: "memory" } }),
      name: "docs",
    })
    await workspace.writeFile("README.md", "needle\n")
    const session = await workspace.startSession()

    await expect(session.search({ pattern: "needle", limit: 0 })).resolves.toEqual([])
  })
})

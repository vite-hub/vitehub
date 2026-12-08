import { describe, expect, it, vi } from "vitest"

import { useShell } from "@vite-hub/shell"
import { createJustBashDriver } from "@vite-hub/shell/providers/just-bash"
import { createReadonlyWorkspaceFs, createWritableWorkspaceFs } from "@vite-hub/shell/workspace"
import { defineWorkspace } from "../src/index.ts"
import { useWorkspaceFacade } from "../src/core/use-tools.ts"
import { registerWorkspace } from "../src/test.ts"

describe("Workspace Shell root directories", () => {
  it.each(["/workspace", "/workspace/", "/"])("recognizes and preserves the virtual root at %s", async (path) => {
    const name = `shell-root-directory-${path}`
    registerWorkspace(name, defineWorkspace({ store: { driver: "memory" } }))
    const workspace = useWorkspaceFacade(name, { mode: "write" })
    await workspace.fs.writeFile("notes.md", "saved content")
    const exists = vi.spyOn(workspace.fs, "exists")
    const mkdir = vi.spyOn(workspace.fs, "mkdir")
    const shellWorkspace = {
      ...workspace.fs,
      async writeFile(filePath: string, content: string | Uint8Array) { await workspace.fs.writeFile(filePath, content) },
    }
    const fs = createWritableWorkspaceFs(shellWorkspace)

    await expect(fs.exists(path)).resolves.toBe(true)
    await expect(fs.stat(path)).resolves.toMatchObject({ isDirectory: true, isFile: false })
    await expect(createReadonlyWorkspaceFs(workspace.fs).exists(path)).resolves.toBe(true)
    await fs.mkdir(path, { recursive: true })
    await expect(fs.mkdir(path)).rejects.toThrow("already exists")
    const shell = useShell({ driver: createJustBashDriver({ commands: ["mkdir"], cwd: "/workspace", fs }) })
    await expect(shell.exec(`mkdir -p ${path}`)).resolves.toMatchObject([undefined, { exitCode: 0, stderr: "" }])

    expect(exists).not.toHaveBeenCalled()
    expect(mkdir).not.toHaveBeenCalled()
    await expect(workspace.fs.readFile("notes.md")).resolves.toBe("saved content")
  })
})

import { describe, expect, it } from "vitest"

import { createReadonlyWorkspaceFs, createWritableWorkspaceFs, runWorkspaceInspectionCommand } from "../src/workspace/index.ts"
import { MemoryWorkspace } from "./workspace-test-utils.ts"

const filesystems = [
  ["read-only", createReadonlyWorkspaceFs],
  ["writable", createWritableWorkspaceFs],
] as const

describe("Workspace shell /dev/null", () => {
  it.each(filesystems)("runs commands that redirect to /dev/null on a %s Workspace", async (_kind, createFs) => {
    const workspace = new MemoryWorkspace({ "docs/README.md": "auth guide\n" })
    const run = async (command: string) => await runWorkspaceInspectionCommand(workspace, command, { fs: createFs(workspace) })

    await expect(run("rg auth docs 2>/dev/null")).resolves.toMatchObject({ exitCode: 0, stderr: "", stdout: "docs/README.md:1:auth guide\n" })
    await expect(run("rg auth docs missing.md 2>/dev/null || true")).resolves.toMatchObject({ exitCode: 0, stderr: "", stdout: "docs/README.md:1:auth guide\n" })
    await expect(run("cat missing.md 2>/dev/null || true")).resolves.toMatchObject({ exitCode: 0, stderr: "", stdout: "" })
    await expect(run("grep auth docs/README.md >/dev/null && echo found")).resolves.toMatchObject({ exitCode: 0, stdout: "found\n" })
    await expect(run("cat < /dev/null && echo empty")).resolves.toMatchObject({ exitCode: 0, stdout: "empty\n" })
    expect(await workspace.list("", { recursive: true })).toEqual([
      { path: "docs", size: undefined, type: "directory" },
      { path: "docs/README.md", size: 11, type: "file" },
    ])
  })

  it.each(filesystems)("distinguishes /dev/null from a relative path on a %s Workspace", async (_kind, createFs) => {
    const workspace = new MemoryWorkspace({})
    const fs = createFs(workspace)

    const result = await runWorkspaceInspectionCommand(workspace, "cat /dev/null", { fs })
    expect(result).toMatchObject({ exitCode: 0, stderr: "", stdout: "" })
    expect(result.workspaceGuardrail).toBeUndefined()
    await expect(runWorkspaceInspectionCommand(workspace, "cat dev/null", { fs })).resolves.toMatchObject({
      workspaceGuardrail: { kind: "missing_path", path: "dev/null" },
    })
  })

  it.each(filesystems)("still refuses other paths outside a %s Workspace", async (kind, createFs) => {
    const workspace = new MemoryWorkspace({})
    const fs = createFs(workspace)

    await expect(runWorkspaceInspectionCommand(workspace, "cat /etc/passwd || true", { fs })).resolves.toMatchObject({ stderr: "cat: /etc/passwd: No such file or directory\n", stdout: "" })
    await expect(runWorkspaceInspectionCommand(workspace, "echo hi > /etc/passwd", { fs })).rejects.toMatchObject({ code: "SHELL_R0013" })
    await expect(runWorkspaceInspectionCommand(workspace, "echo hi > /dev/nullx", { fs })).rejects.toMatchObject({ code: "SHELL_R0013" })
    await expect(fs.readdir("/dev/null")).rejects.toMatchObject({ code: "SHELL_R0013" })
    await expect(fs.mkdir("/dev/null")).rejects.toMatchObject({ code: kind === "read-only" ? "SHELL_R0014" : "SHELL_R0013" })
    await expect(fs.stat("/dev/null/x")).rejects.toMatchObject({ code: "SHELL_R0013" })
  })
})

import { describe, expect, it } from "vitest"

import { useShell } from "../src/index.ts"
import { createJustBashDriver } from "../src/providers/just-bash.ts"
import {
  cleanWorkspaceMutationPath,
  cleanWorkspaceShellPath,
  createReadonlyWorkspaceFs,
  createWritableWorkspaceFs,
  runWorkspaceInspectionCommand,
  workspaceMountPoint,
} from "../src/workspace/index.ts"
import { MemoryWorkspace } from "./workspace-test-utils.ts"
import { unwrap } from "./unwrap.ts"

class DirectoryWorkspace extends MemoryWorkspace {
  override stat(path: string) {
    return super.stat(path.replace(/\/+$/, ""))
  }

  override list(path = "", options: { recursive?: boolean } = {}) {
    return super.list(path.replace(/\/+$/, ""), options)
  }
}

const filesystems = [
  ["read-only", createReadonlyWorkspaceFs],
  ["writable", createWritableWorkspaceFs],
] as const

describe("Workspace shell path whitespace", () => {
  it.each([
    { path: "report.md ", command: "cat 'report.md '", cwd: "/workspace" },
    { path: " report.md", command: "cat ' report.md'", cwd: "/workspace" },
    { path: " ", command: "cat ' '", cwd: "/workspace" },
    { path: "folder /report.md", command: "cat report.md", cwd: "/workspace/folder " },
  ])("reads $path through inspection", async ({ path, command, cwd }) => {
    const workspace = new MemoryWorkspace({ [path]: "exact file\n" })
    const result = await runWorkspaceInspectionCommand(workspace, command, {
      cwd,
      fs: createReadonlyWorkspaceFs(workspace),
    })
    expect(result).toMatchObject({ exitCode: 0, stdout: "exact file\n" })
  })

  it.each(["report.md ", " report.md", " "])("preserves the mutation target %j", (path) => {
    expect(cleanWorkspaceMutationPath(path)).toBe(path)
    expect(cleanWorkspaceShellPath(`/workspace/${path}`)).toBe(path)
  })

  it.each(["", ".", "./", "/", "/workspace"])("keeps %j as the root", (path) => {
    expect(cleanWorkspaceShellPath(path)).toBe("")
    expect(() => cleanWorkspaceMutationPath(path)).toThrow("root is not a valid mutation target")
  })
})

describe("Workspace directory paths", () => {
  const createWorkspace = () => new DirectoryWorkspace({
    "models/orders.sql": "select * from orders\n",
    "models/nested/items.sql": "select * from items\n",
  })

  it.each(["/workspace/models", "/workspace/models/", "/workspace/models//", "/workspace/models/./"])("lists and copies complete child paths for %s", async (path) => {
    const workspace = createWorkspace()
    const fs = createWritableWorkspaceFs(workspace)

    expect(await fs.readdir(path)).toEqual(["nested", "orders.sql"])
    await fs.cp(path, "/workspace/archive", { recursive: true })
    expect(await fs.readdir("/workspace/archive")).toEqual(["nested", "orders.sql"])
    expect(await fs.readFile("/workspace/archive/orders.sql")).toBe("select * from orders\n")
    expect(await fs.readFile("/workspace/archive/nested/items.sql")).toBe("select * from items\n")
    expect(await workspace.readFile("models/orders.sql")).toBe("select * from orders\n")
  })

  it("lists a directory with a trailing slash through Just Bash", async () => {
    const runtime = useShell({
      driver: createJustBashDriver({
        commands: ["ls"],
        cwd: workspaceMountPoint,
        fs: createWritableWorkspaceFs(createWorkspace()),
      }),
    })

    await expect(unwrap(runtime.exec("ls models/"))).resolves.toMatchObject({
      exitCode: 0,
      stderr: "",
      stdout: expect.stringMatching(/nested[\s\S]*orders\.sql|orders\.sql[\s\S]*nested/),
    })
  })
})

describe("Workspace shell /dev/null", () => {
  it.each(filesystems)("runs commands that redirect to /dev/null on a %s Workspace", async (_kind, createFs) => {
    const workspace = new MemoryWorkspace({ "docs/README.md": "auth guide\n" })
    const run = (command: string) => runWorkspaceInspectionCommand(workspace, command, { fs: createFs(workspace) })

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

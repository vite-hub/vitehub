import { describe, expect, it } from "vitest"

import { useShell } from "@vite-hub/shell"
import { defineWorkspace, useWorkspace } from "../src/index.ts"
import { registerWorkspace } from "../src/test.ts"

describe("Workspace Shell working directory", () => {
  it.each([
    { driver: undefined, exec: undefined, cwd: "/workspace", content: "root" },
    { driver: "/workspace/docs", exec: undefined, cwd: "/workspace/docs", content: "nested" },
    { driver: "/workspace/docs", exec: "/workspace", cwd: "/workspace", content: "root" },
  ])("executes and reports cwd $cwd with driver $driver and exec $exec", async ({ driver, exec, cwd, content }) => {
    const name = `shell-default-cwd-${driver}-${exec}`
    registerWorkspace(name, defineWorkspace({ store: { driver: "memory" } }))
    const workspace = useWorkspace(name, { mode: "write" })
    await workspace.fs.writeFile("notes.md", "root")
    await workspace.fs.writeFile("docs/notes.md", "nested")
    const shell = useShell({ workspace, commands: ["pwd", "cat"], cwd: driver })

    await expect(shell.exec("pwd", { cwd: exec })).resolves.toMatchObject([undefined, { cwd, exitCode: 0, stdout: `${cwd}\n` }])
    await expect(shell.exec("cat notes.md", { cwd: exec })).resolves.toMatchObject([undefined, { cwd, exitCode: 0, stdout: content }])
    await expect(shell.exec("cat /workspace/notes.md", { cwd: exec })).resolves.toMatchObject([undefined, { cwd, exitCode: 0, stdout: "root" }])
  })
})

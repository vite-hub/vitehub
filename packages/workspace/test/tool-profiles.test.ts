import { buildPluginHookInput } from "@vite-hub/internal/agent-plugins"
import { afterEach, describe, expect, it } from "vitest"

import { createWorkspaceTools } from "../src/ai.ts"
import { defineWorkspace } from "../src/core/define.ts"
import { registerWorkspace, resetWorkspaceRegistry } from "../src/core/registry.ts"
import { createWorkspace } from "../src/core/workspace.ts"

interface Profile {
  input: (input: unknown) => Record<string, unknown> | undefined
  name: string
  result: (output: unknown) => Record<string, unknown> | undefined
}

afterEach(() => resetWorkspaceRegistry())

function tools() {
  const workspace = createWorkspace(registerWorkspace("profiles", defineWorkspace({ store: { driver: "memory" } })))
  return createWorkspaceTools(workspace, { operations: { write: true } }) as unknown as Record<string, { execute: (input: unknown, options: unknown) => Promise<unknown>, pluginProfile?: Profile }>
}

function hookInputs(name: string, input: unknown, output: unknown) {
  const profile = tools()[name]!.pluginProfile!
  const call = { cwd: "/workspace", session_id: "s", tool_input: input, tool_name: name, tool_use_id: "t" }
  const pre = buildPluginHookInput("PreToolUse", { ...call, tool_profile: { input: profile.input(input)!, name: profile.name } as never })
  const post = buildPluginHookInput("PostToolUse", { ...call, tool_profile: { input: profile.input(input)!, name: profile.name, result: profile.result(output)! } as never, tool_result: output })
  expect([...pre.reports, ...post.reports]).toEqual([])
  return { post: post.value?.tool_profile, pre: pre.value?.tool_profile }
}

describe("Workspace tool profiles", () => {
  it("projects shell calls into the shell profile", async () => {
    const output = await tools().shell!.execute({ command: "pwd" }, { toolCallId: "t", messages: [] })
    expect(hookInputs("shell", { command: "pwd" }, output)).toEqual({
      post: { input: { command: "pwd" }, name: "shell", result: { exit_code: 0, output: "/workspace\n" } },
      pre: { input: { command: "pwd" }, name: "shell" },
    })
  })

  it("omits the shell result when there is no exit code", () => {
    expect(tools().shell!.pluginProfile!.result({ exitCode: null, stderr: "", stdout: "" })).toBeUndefined()
  })

  it("projects writeFile and appendFile into file.modify write and edit", () => {
    expect(hookInputs("writeFile", { content: "a", path: "/workspace/notes/a.md" }, { path: "notes/a.md" })).toEqual({
      post: { input: { operations: [{ kind: "write", path: "/workspace/notes/a.md" }] }, name: "file.modify", result: {} },
      pre: { input: { operations: [{ kind: "write", path: "/workspace/notes/a.md" }] }, name: "file.modify" },
    })
    expect(hookInputs("appendFile", { content: "b", path: "log.txt" }, { path: "log.txt" }).pre).toEqual({
      input: { operations: [{ kind: "edit", path: "/workspace/log.txt" }] },
      name: "file.modify",
    })
  })

  it("declares no profile on tools that accept directories", () => {
    const all = tools()
    for (const name of ["deletePath", "makeDir", "copyFile", "rename"]) expect(all[name]!.pluginProfile).toBeUndefined()
  })
})

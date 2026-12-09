import { describe, expect, it, vi } from "vitest"
import { runRuleFixture } from "vite-doctor/testkit"

import { noRemovedApis } from "../../src/doctor/rules/integrations.ts"
import { codes, doctorTestTimeout, lines } from "../doctor-helpers.ts"

vi.setConfig({ testTimeout: doctorTestTimeout })

describe("vitehub/no-removed-apis: workspace", () => {
  it("reports the movePath and copyPath tool opt-outs", async () => {
    const files = {
      "server/api/tools.ts": lines(
        "import { useWorkspace } from \"vite-hub/workspace\"",
        "const workspace = useWorkspace(\"docs\", { mode: \"write\" })",
        "export const tools = workspace.tools.write({ copyPath: false, copyFile: true, movePath: false })",
      ),
    }
    const result = await runRuleFixture({ rule: noRemovedApis, framework: "vite", files })
    const text = JSON.stringify(result.diagnostics)
    expect(text).toContain("copyPath")
    expect(text).toContain("movePath")
    expect(text).toContain("keep the tool disabled if either option is false")
  })

  it("reports the Workspace rename table", async () => {
    const files = {
      "server/workspaces/docs.ts": lines(
        "import { source } from \"vite-hub/workspace\"",
        "export const docs = source.github({ repo: \"acme/docs\" })",
      ),
    }
    const result = await runRuleFixture({ rule: noRemovedApis, framework: "vite", files })
    expect(JSON.stringify(result.diagnostics)).toContain("`github(options)`")
  })

  it("reports the removed Workspace files entry and the abortSignal option", async () => {
    const files = {
      "server/api/files.ts": lines(
        "import { useWorkspaceFiles } from \"vite-hub/workspace/files\"",
        "import { useWorkspace } from \"vite-hub/workspace\"",
        "export default async () => {",
        "  const workspace = useWorkspace(\"docs\", { mode: \"write\" })",
        "  const [, session] = await workspace.startSession({ abortSignal: AbortSignal.timeout(1000) })",
        "  await session.exec(\"ls\", [], { abortSignal: AbortSignal.timeout(1000) })",
        "  return useWorkspaceFiles",
        "}",
        "export const deploy = async (session: SDK) => session.close({ abortSignal: AbortSignal.timeout(1000) })",
      ),
    }
    const result = await runRuleFixture({ rule: noRemovedApis, framework: "vite", files })
    const text = JSON.stringify(result.diagnostics)
    expect(text).toContain("`vite-hub/workspace/files` no longer exists")
    expect(text).toContain("`workspace.startSession()` no longer reads `abortSignal`")
    expect(text).toContain("`session.exec()` no longer reads `abortSignal`")
    expect(text).not.toContain("`session.close()` no longer reads `abortSignal`")
  })

  it("reports Workspace tuples used as a value or a condition", async () => {
    const files = {
      "server/api/notes.ts": lines(
        "import { useWorkspace } from \"vite-hub/workspace\"",
        "export const read = async (path: string) => {",
        "  const ws = useWorkspace(\"docs\")",
        "  if (await ws.fs.exists(path)) return null",
        "  const text = await ws.fs.readFile(path)",
        "  const entries = (await useWorkspace(\"docs\").fs.list(\"\")).length",
        "  const head = `${await ws.history.head()}`",
        "  return [text, entries, head]",
        "}",
        "export const view = async (id: string) => {",
        "  const { history } = useWorkspace(\"docs\", { mode: \"write\" })",
        "  const [, revision] = await history.open(id)",
        "  const snapshot = await useWorkspace(\"docs\", { mode: \"write\" }).snapshot()",
        "  return !(await revision.stat(\"a.md\")) ? snapshot : null",
        "}",
      ),
    }
    expect(await codes(noRemovedApis, files)).toEqual(Array(6).fill("VHUB0033"))
    const text = JSON.stringify((await runRuleFixture({ rule: noRemovedApis, framework: "vite", files })).diagnostics)
    expect(text).toContain("`ws.fs.exists()` of `vite-hub/workspace` returns `[error, data]`")
    expect(text).toContain("const [error, data] = await ws.fs.exists(...)")
    expect(text).toContain("`revision.stat()`")
  })

  it("accepts destructured and returned Workspace tuples", async () => {
    expect(await codes(noRemovedApis, {
      "server/api/notes.ts": lines(
        "import { useWorkspace } from \"vite-hub/workspace\"",
        "export const read = async (path: string) => {",
        "  const ws = useWorkspace(\"docs\")",
        "  const [error, data] = await ws.fs.readFile(path)",
        "  const [, exists] = await ws.fs.exists(path)",
        "  if (error || !exists) return null",
        "  return data",
        "}",
        "export const pass = (path: string) => useWorkspace(\"docs\").fs.readFile(path)",
        "export const forward = (path: string) => {",
        "  const ws = useWorkspace(\"docs\")",
        "  return ws.fs.readFile(path)",
        "}",
        "export const store = async (path: string) => {",
        "  const ws = useWorkspace(\"docs\")",
        "  const result = await ws.fs.readFile(path)",
        "  const [error, data] = result",
        "  let existence",
        "  existence = await ws.fs.exists(path)",
        "  return error ? null : [data, existence[1]]",
        "}",
        "export const fallback = async (cached: [undefined, string] | undefined, path: string) => {",
        "  const ws = useWorkspace(\"docs\")",
        "  const [, data] = cached ?? await ws.fs.readFile(path)",
        "  return data",
        "}",
        "export const local = async (fs: { exists(path: string): Promise<boolean> }) => {",
        "  if (await fs.exists(\"a\")) return 1",
        "}",
      ),
    })).toEqual([])
  })

  it.each(["enabled && await ws.fs.exists(path)", "enabled || await ws.fs.exists(path)", "enabled && (fallback || await ws.fs.exists(path))"])("reports a Workspace tuple tested in %s", async (condition) => {
    expect(await codes(noRemovedApis, {
      "server/api/notes.ts": lines(
        "import { useWorkspace } from \"vite-hub/workspace\"",
        "export const read = async (enabled: boolean, fallback: boolean, path: string) => {",
        "  const ws = useWorkspace(\"docs\")",
        `  if (${condition}) return null`,
        "}",
      ),
    })).toEqual(["VHUB0033"])
  })

  it("reports the movePath and copyPath tool opt-outs", async () => {
    const files = {
      "server/api/tools.ts": lines(
        "import { useWorkspace } from \"vite-hub/workspace\"",
        "const workspace = useWorkspace(\"docs\", { mode: \"write\" })",
        "export const tools = workspace.tools.write({ copyPath: false, movePath: false })",
      ),
    }
    const result = await runRuleFixture({ rule: noRemovedApis, framework: "vite", files })
    const text = JSON.stringify(result.diagnostics)
    expect(text).toContain("copyPath")
    expect(text).toContain("movePath")
  })

  it("reports retryDelayMs and a number retryDelay on Workspace preparation", async () => {
    const files = {
      "server/plugins/prepare.ts": lines(
        "import { createWorkspacePreparation } from \"vite-hub/workspace/runtime\"",
        "export const a = createWorkspacePreparation({ retryDelayMs: 2000, workspace: \"docs\" })",
        "export const b = createWorkspacePreparation({ retryDelay: 5000, workspace: \"docs\" })",
      ),
    }
    const text = JSON.stringify((await runRuleFixture({ rule: noRemovedApis, framework: "vite", files })).diagnostics)
    expect(text).toContain("retryDelayMs")
    expect(text).toContain("retryDelay")
    expect(text).toContain("5000")
  })
})

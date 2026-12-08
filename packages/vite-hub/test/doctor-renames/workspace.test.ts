import { describe, expect, it, vi } from "vitest"
import { runRuleFixture } from "vite-doctor/testkit"

import { noRemovedApis } from "../../src/doctor/rules/integrations.ts"
import { codes, doctorTestTimeout, lines } from "../doctor-helpers.ts"

vi.setConfig({ testTimeout: doctorTestTimeout })

describe("vitehub/no-removed-apis: workspace", () => {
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
        "export const guarded = async (path: string, enabled: boolean) => {",
        "  const ws = useWorkspace(\"docs\")",
        "  if (enabled && await ws.fs.exists(path)) return 1",
        "  while (!enabled || await ws.fs.exists(path)) break",
        "}",
      ),
    }
    expect(await codes(noRemovedApis, files)).toEqual(Array(8).fill("VHUB0033"))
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
        "export const later = async (path: string) => {",
        "  const result = await useWorkspace(\"docs\").fs.readFile(path)",
        "  const [error, data] = result",
        "  let other",
        "  other = await useWorkspace(\"docs\").fs.exists(path)",
        "  return error ? other[0] : data",
        "}",
        "export const pass = (path: string) => useWorkspace(\"docs\").fs.readFile(path)",
        "export const forward = (path: string) => {",
        "  const ws = useWorkspace(\"docs\")",
        "  return ws.fs.readFile(path)",
        "}",
        "export const local = async (fs: { exists(path: string): Promise<boolean> }) => {",
        "  if (await fs.exists(\"a\")) return 1",
        "}",
      ),
    })).toEqual([])
  })
})

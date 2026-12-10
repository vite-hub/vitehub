import { describe, expect, it } from "vitest"

import { runCodemod } from "../../src/index.ts"
import { planRenames } from "../../src/primitives/index.ts"

import { renames } from "@vite-hub/internal/renames"

import { scratchApps } from "./helpers.ts"

const createApp = scratchApps("workspace")

describe("primitives: workspace", () => {
  it.each(["copyFile: true", "...defaults"])("does not rewrite an opt-out next to %s", (option) => {
    const code = [
      "import { useWorkspace } from \"vite-hub/workspace\"",
      "const workspace = useWorkspace(\"docs\", { mode: \"write\" })",
      `const tools = workspace.tools.write({ copyPath: false, ${option} })`,
    ].join("\n")
    const plan = planRenames("a.ts", code, renames)
    expect(plan?.after).toBeUndefined()
    expect(plan?.followUps).toEqual([{ line: 3, message: expect.stringContaining("Keep the tool disabled") }])
  })

  it("renames the movePath and copyPath tool opt-outs", () => {
    const code = [
      "import { useWorkspace } from \"vite-hub/workspace\"",
      "const workspace = useWorkspace(\"docs\", { mode: \"write\" })",
      "const tools = workspace.tools.write({ writeFile: true, copyPath: false, movePath: false })",
      "",
    ].join("\n")
    expect(planRenames("a.ts", code, renames)?.after).toBe([
      "import { useWorkspace } from \"vite-hub/workspace\"",
      "const workspace = useWorkspace(\"docs\", { mode: \"write\" })",
      "const tools = workspace.tools.write({ writeFile: true, copyFile: false, rename: false })",
      "",
    ].join("\n"))
  })

  it("reports the removed Workspace source namespace", async () => {
    const cwd = await createApp({
      "server/workspaces/docs.ts": "import { source } from \"vite-hub/workspace\"\nexport const docs = source.github({ repo: \"acme/docs\" })\n",
    })
    const run = await runCodemod("primitives", { cwd, dryRun: true })
    const messages = run.result.followUps.map(followUp => followUp.message).join("\n")
    expect(messages).toContain("`source` no longer exists in `vite-hub/workspace`")
    expect(messages).toContain("`github(options)`")
  })

  it("renames abortSignal to signal on Workspace calls", () => {
    const code = [
      "import { useWorkspace } from \"vite-hub/workspace\"",
      "const workspace = useWorkspace(\"docs\", { mode: \"write\" })",
      "const [, session] = await workspace.startSession({ abortSignal })",
      "await session.exec(\"ls\", [], { abortSignal: controller.signal })",
      "async function deploy(session, workspace) {",
      "  await workspace.startSession({ abortSignal })",
      "  await session.exec(\"ls\", [], { abortSignal })",
      "}",
      "",
    ].join("\n")
    expect(planRenames("a.ts", code, renames)?.after).toBe([
      "import { useWorkspace } from \"vite-hub/workspace\"",
      "const workspace = useWorkspace(\"docs\", { mode: \"write\" })",
      "const [, session] = await workspace.startSession({ signal: abortSignal })",
      "await session.exec(\"ls\", [], { signal: controller.signal })",
      "async function deploy(session, workspace) {",
      "  await workspace.startSession({ abortSignal })",
      "  await session.exec(\"ls\", [], { abortSignal })",
      "}",
      "",
    ].join("\n"))
  })

  it("leaves mixed Workspace tool spellings for manual migration", () => {
    const code = [
      "import { useWorkspace } from \"vite-hub/workspace\"",
      "const workspace = useWorkspace(\"docs\", { mode: \"write\" })",
      "const tools = workspace.tools.write({ copyPath: false, copyFile: true, movePath: false, rename: true })",
    ].join("\n")
    const result = planRenames("a.ts", code, renames)
    expect(result?.after).toBeUndefined()
    expect(result?.followUps).toEqual([
      { line: 3, message: expect.stringContaining("`movePath` and `rename`") },
      { line: 3, message: expect.stringContaining("`copyPath` and `copyFile`") },
    ])
  })

  it("renames retryDelayMs and rewrites the number to a duration", () => {
    const code = [
      "import { createWorkspacePreparation } from \"vite-hub/workspace/runtime\"",
      "export const preparation = createWorkspacePreparation({ retryDelayMs: 10000, workspace: \"docs\" })",
      "",
    ].join("\n")
    expect(planRenames("a.ts", code, renames)?.after).toBe([
      "import { createWorkspacePreparation } from \"vite-hub/workspace/runtime\"",
      "export const preparation = createWorkspacePreparation({ retryDelay: \"10s\", workspace: \"docs\" })",
      "",
    ].join("\n"))
  })

  it("preserves a computed string key when migrating retryDelayMs", () => {
    const code = [
      'import { createWorkspacePreparation } from "vite-hub/workspace/runtime"',
      'createWorkspacePreparation({ ["retryDelayMs"]: 10000, workspace: "docs" })',
    ].join("\n")
    expect(planRenames("a.ts", code, renames)?.after).toBe(code.replace('["retryDelayMs"]: 10000', '["retryDelay"]: "10s"'))
  })

  it.each(["retryDelayMs", "retryDelayMs: null", "retryDelayMs: 1e-8"])("leaves %s for manual retry delay migration", (option) => {
    const code = [
      "import { createWorkspacePreparation } from \"vite-hub/workspace/runtime\"",
      "const retryDelayMs = Number(process.env.PREPARATION_RETRY_MS ?? 1000)",
      `export const preparation = createWorkspacePreparation({ workspace: "docs", ${option} })`,
      "",
    ].join("\n")
    const plan = planRenames("a.ts", code, renames)
    expect(plan?.after).toBeUndefined()
    expect(plan?.followUps).toEqual([
      { line: 3, message: expect.stringContaining("Replace `retryDelayMs` with `retryDelay` by hand") },
    ])
  })
})

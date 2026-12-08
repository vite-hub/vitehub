import { describe, expect, it } from "vitest"

import { runCodemod } from "../../src/index.ts"
import { planRenames } from "../../src/primitives/index.ts"

import { renames } from "@vite-hub/internal/renames"

import { scratchApps } from "./helpers.ts"

const createApp = scratchApps("sandbox")

describe("primitives: sandbox", () => {
  it("applies the Sandbox table", async () => {
    const cwd = await createApp({
      "server/api/build.ts": [
        "import { resolveSandbox, useSandbox } from \"vite-hub/sandbox\"",
        "export const old = () => resolveSandbox({ runtime: \"vercel\" }, {})",
        "export const run = () => useSandbox().exec(\"ls\")",
        "export const wait = (sandbox: ReturnType<typeof useSandbox>) => sandbox.exec(\"ls\", [], { timeout: 5000 })",
        "",
      ].join("\n"),
    })
    const run = await runCodemod("primitives", { cwd, dryRun: true })
    expect(run.result.edits[0]?.after).toContain("{ timeout: \"5s\" }")
    expect(run.result.followUps.map(followUp => followUp.message).join("\n")).toContain("`resolveSandbox` no longer exists in `vite-hub/sandbox`")
  })

  it("renames the session file methods of the Sandbox table", () => {
    const code = [
      "import type { SandboxRuntime } from \"vite-hub/sandbox\"",
      "const session = { files: { async read(path) { return null }, write: async () => {}, remove, exists: async () => true } }",
      "await open.files.move(\"a\", \"b\")",
      "await open.other.read(\"a\")",
      "",
    ].join("\n")
    expect(planRenames("a.ts", code, renames)?.after).toBe([
      "import type { SandboxRuntime } from \"vite-hub/sandbox\"",
      "const session = { files: { async readFile(path) { return null }, writeFile: async () => {}, rm: remove, exists: async () => true } }",
      "await open.files.rename(\"a\", \"b\")",
      "await open.other.read(\"a\")",
      "",
    ].join("\n"))
  })
  it("renames the files namespace of a Sandbox handle and its session to fs", () => {
    const code = [
      "import { useSandbox } from \"vite-hub/sandbox\"",
      "const sandbox = useSandbox()",
      "await sandbox.files.readFile(\"a\")",
      "await sandbox.files.read(\"a\")",
      "await useSandbox(\"b\").files.writeFile(\"a\", \"b\")",
      "const { files } = sandbox",
      "const [error, session] = await sandbox.open()",
      "await session.files.list(\".\")",
      "const other = { files: [] }",
      "other.files.push(1)",
      "const inbox = { files: { read() {}, list() {} } }",
      "inbox.files.list()",
      "",
    ].join("\n")
    expect(planRenames("a.ts", code, renames)?.after).toBe([
      "import { useSandbox } from \"vite-hub/sandbox\"",
      "const sandbox = useSandbox()",
      "await sandbox.fs.readFile(\"a\")",
      "await sandbox.fs.readFile(\"a\")",
      "await useSandbox(\"b\").fs.writeFile(\"a\", \"b\")",
      "const { fs: files } = sandbox",
      "const [error, session] = await sandbox.open()",
      "await session.fs.list(\".\")",
      "const other = { files: [] }",
      "other.files.push(1)",
      "const inbox = { files: { readFile() {}, list() {} } }",
      "inbox.files.list()",
      "",
    ].join("\n"))
  })
})

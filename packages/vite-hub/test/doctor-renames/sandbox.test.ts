import { describe, expect, it, vi } from "vitest"
import { runRuleFixture } from "vite-doctor/testkit"

import { noRemovedApis } from "../../src/doctor/rules/integrations.ts"
import { doctorTestTimeout, lines } from "../doctor-helpers.ts"

vi.setConfig({ testTimeout: doctorTestTimeout })

describe("vitehub/no-removed-apis: sandbox", () => {
  it("reports the Sandbox rename table", async () => {
    const files = {
      "server/api/build.ts": lines(
        "import { resolveSandbox, type VercelSandboxOptions } from \"vite-hub/sandbox\"",
        "import { useSandbox } from \"vite-hub/sandbox\"",
        "export const old = () => resolveSandbox({ runtime: \"vercel\" }, {})",
        "export const run = async () => {",
        "  const sandbox = useSandbox()",
        "  return await sandbox.exec(\"ls\", [], { timeout: 5000 })",
        "}",
      ),
    }
    const result = await runRuleFixture({ rule: noRemovedApis, framework: "vite", files })
    const text = JSON.stringify(result.diagnostics)
    expect(text).toContain("useSandbox(id?")
    expect(text).toContain("@vite-hub/sandbox/drivers/vercel")
    expect(text).toContain("Write `\\\"5s\\\"` instead of `5000`")
  })

  it("reports renamed session file methods of the Sandbox rename table", async () => {
    const files = {
      "server/utils/runtime.ts": lines(
        "import type { SandboxRuntime } from \"vite-hub/sandbox\"",
        "export const files = { async read(path: string) { return null }, write: async () => {}, exists: async () => true }",
        "export const session = { files: { async read(path: string) { return null }, remove: async () => {} } }",
        "export const copy = async (open: { files: { read(path: string): Promise<null>, move(a: string, b: string): Promise<void> } }) => {",
        "  await open.files.read(\"a\")",
        "  await open.files.move(\"a\", \"b\")",
        "  await open.other.read(\"a\")",
        "}",
      ),
      "server/utils/unrelated.ts": "export const read = (open: { files: { read(): void } }) => open.files.read()\n",
    }
    const result = await runRuleFixture({ rule: noRemovedApis, framework: "vite", files })
    const messages = result.diagnostics.map(diagnostic => JSON.stringify(diagnostic))
    expect(messages.filter(message => message.includes("server/utils/runtime.ts"))).toHaveLength(4)
    expect(messages.some(message => message.includes("unrelated.ts"))).toBe(false)
    const text = JSON.stringify(result.diagnostics)
    for (const [from, to] of [["read", "readFile"], ["remove", "rm"], ["move", "rename"]]) expect(text).toContain(`Rename \`files.${from}\` to \`files.${to}\``)
  })
  it("reports the files namespace of a Sandbox handle and its session", async () => {
    const files = {
      "server/api/files.ts": lines(
        "import { useSandbox } from \"vite-hub/sandbox\"",
        "export const run = async () => {",
        "  const sandbox = useSandbox()",
        "  await sandbox.files.readFile(\"a\")",
        "  await useSandbox(\"b\").files.writeFile(\"a\", \"b\")",
        "  const { files } = sandbox",
        "  const [error, session] = await sandbox.open()",
        "  if (session) await session.files.list(\".\")",
        "  await sandbox.fs.readFile(\"a\")",
        "  const other = { files: [1] }",
        "  return [files, error, other.files]",
        "}",
      ),
    }
    const result = await runRuleFixture({ rule: noRemovedApis, framework: "vite", files })
    const messages = result.diagnostics.map(diagnostic => JSON.stringify(diagnostic)).filter(message => message.includes("no longer has `files`"))
    expect(messages).toHaveLength(4)
    expect(messages.join("\n")).toContain("useSandbox().open()")
  })
})

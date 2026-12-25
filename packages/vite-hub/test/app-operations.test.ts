import { spawnSync } from "node:child_process"
import { rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import { describe, expect, it, onTestFinished, vi } from "vitest"
import { createServer, type PluginOption } from "vite"
import { callOperation } from "@vite-hub/internal/operations"
import { vitehub } from "vite-hub"
import { tempDir } from "./support/temp-dir.ts"

const packageRoot = fileURLToPath(new URL("..", import.meta.url))

function operationModule(name: string, options: { cli?: string, description: string }): string {
  return [
    "import * as v from 'valibot'",
    "import { defineOperation } from 'vite-hub/operations'",
    "import { listReports } from '../lib/reports'",
    "",
    "export default defineOperation({",
    `  name: ${JSON.stringify(name)},`,
    `  description: ${JSON.stringify(options.description)},`,
    `  section: ${JSON.stringify(name.split(".")[0])},`,
    "  kind: 'read',",
    "  mcp: { catalog: true },",
    ...options.cli ? [`  cli: ${options.cli},`] : [],
    "  input: v.object({ team: v.string() }),",
    "  run: ({ team }) => listReports(team),",
    "})",
    "",
  ].join("\n")
}

const pathOperationModule = [
  "import * as v from 'valibot'",
  "import { defineOperation } from 'vite-hub/operations'",
  "import listReports from '../lib/reports'",
  "",
  "export default defineOperation({",
  "  description: 'List the archived reports.',",
  "  kind: 'read',",
    "  mcp: { catalog: true },",
  "  input: v.object({ team: v.string() }),",
  "  run: ({ team }) => listReports(team),",
  "})",
  "",
].join("\n")

function app(name: string, files: Record<string, string>): Promise<string> {
  return tempDir(`.app-operations-${name}-`, {
    "package.json": JSON.stringify({ name: "reports-app", type: "module" }),
    "server/lib/reports.ts": "export const listReports = (team: string) => [{ team, title: 'Weekly sales' }]\n",
    ...files,
  }, { nodeModules: true, parent: join(packageRoot, "test") })
}

async function nitroPlugin(): Promise<PluginOption> {
  const { nitro } = (await import("nitro/vite" as string)) as { nitro: () => PluginOption }
  return nitro()
}

describe("operations in server/operations/", () => {
  it.each([
    ["a name", "INTERNAL_B0048", operationModule("reports.list", { description: "List the archived reports." })],
    ["a CLI command", "the CLI command \"reports list\" is already the command of", operationModule("archive.list", { cli: "{ command: ['reports', 'list'] }", description: "List the archived reports." })],
  ])("fails a build without console when two modules with extensionless imports share %s", async (_case, reason, archive) => {
    const root = await app("build", {
      "index.html": "<main>Reports</main>\n",
      "server/operations/archive.ts": archive,
      "server/operations/reports.ts": operationModule("reports.list", { description: "List the reports of a team." }),
    })

    const script = [
      "const { build } = await import('vite')",
      "const { vitehub } = await import('vite-hub')",
      "const { nitro } = await import('nitro/vite')",
      "await build({ configFile: false, logLevel: 'silent', plugins: [vitehub({ host: 'node' }), nitro()], root: process.cwd() }).then(() => console.log('built'), error => console.log(error.code ?? error.message))",
    ].join("\n")
    const result = spawnSync(process.execPath, ["--input-type=module", "--eval", script], { cwd: root, encoding: "utf8" })

    expect(result.stdout).toContain(reason)
  }, 90_000)

  it("serves an added operation and stops serving a removed one on a running dev server", async () => {
    const root = await app("dev", {
      "server/operations/archive/list.ts": pathOperationModule,
      "server/operations/lib/reports.ts": "export default (team: string) => [{ team, title: 'Weekly sales' }]\n",
      "server/operations/reports.ts": operationModule("reports.list", { description: "List the reports of a team." }),
    })
    const server = await createServer({
      configFile: false,
      logLevel: "silent",
      plugins: [vitehub({ host: "node" }), await nitroPlugin()],
      root,
      server: { hmr: false, host: "127.0.0.1", port: 0 },
    })
    onTestFinished(() => server.close())
    await server.listen()
    const target = { env: {}, roots: [root], url: server.resolvedUrls!.local[0]! }
    await expect(callOperation(target, "reports.list", { team: "acme" })).resolves.toMatchObject({ ok: true, output: [{ team: "acme" }] })
    await expect(callOperation(target, "archive.list", { team: "acme" })).resolves.toMatchObject({ ok: true, output: [{ team: "acme" }] })

    await writeFile(join(root, "server/operations/digest.ts"), operationModule("digest.list", { description: "List the digests of a team." }))
    await vi.waitFor(async () => {
      await expect(callOperation(target, "digest.list", { team: "acme" })).resolves.toMatchObject({ ok: true, output: [{ team: "acme" }] })
    }, { interval: 250, timeout: 20_000 })

    await rm(join(root, "server/operations/reports.ts"))
    await vi.waitFor(async () => {
      await expect(callOperation(target, "reports.list", { team: "acme" })).resolves.toMatchObject({ failure: { code: "WHOCALLS_UNKNOWN_OPERATION" }, ok: false })
    }, { interval: 250, timeout: 20_000 })
    await expect(callOperation(target, "project.get", {})).resolves.toMatchObject({ ok: true, output: { name: "reports-app" } })
    await expect(callOperation(target, "digest.list", { team: "acme" })).resolves.toMatchObject({ ok: true })
  }, 90_000)
})

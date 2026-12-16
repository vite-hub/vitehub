import { spawnSync } from "node:child_process"
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

import { afterEach, describe, expect, it, vi } from "vitest"
import { createServer, type PluginOption } from "vite"
import { callOperation } from "@vite-hub/internal/operations"
import { vitehub } from "vite-hub"

const packageRoot = fileURLToPath(new URL("..", import.meta.url))
const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { force: true, recursive: true })))
})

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

async function app(name: string, files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(packageRoot, "test", `.app-operations-${name}-`))
  roots.push(root)
  await symlink(join(packageRoot, "../../node_modules"), join(root, "node_modules"), "dir")
  const all = {
    "package.json": JSON.stringify({ name: "reports-app", type: "module" }),
    "server/lib/reports.ts": "export const listReports = (team: string) => [{ team, title: 'Weekly sales' }]\n",
    ...files,
  }
  for (const [file, contents] of Object.entries(all)) {
    await mkdir(dirname(join(root, file)), { recursive: true })
    await writeFile(join(root, file), contents)
  }
  return root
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
    try {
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
    }
    finally {
      await server.close()
    }
  }, 90_000)
})

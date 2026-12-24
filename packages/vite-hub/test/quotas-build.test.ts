import { readdir, readFile } from "node:fs/promises"
import { delimiter, join } from "node:path"

import { createBuilder } from "vite"
import { describe, expect, it, onTestFinished, vi } from "vitest"

import { vitehub } from "../src/index.ts"
import { resolveGeneratedConsoleApp } from "../src/console/vite.ts"
import { freePort, startBuiltServer } from "./content-preview-fixture.ts"
import { consoleTestKey, signedRpcRequest } from "./support/console-signature.ts"
import { createProject, path, runCli } from "./support/content-cms.ts"
import { operationRpcResponseResult } from "./support/operation-rpc.ts"

describe("Quotas in a built Nitro 3 app", () => {
  it("adds the tables, refuses the run over the limit, rolls back a false when, and lists usage over RPC and the CLI", async () => {
    const root = await createProject({
      "index.html": "<!doctype html><html><head><title>Fixture</title></head><body><main>ok</main></body></html>\n",
      "package.json": JSON.stringify({ name: "quotas-build", private: true, type: "module" }),
      "server/quotas.ts": [
        "import { defineQuotas } from 'vite-hub/quotas'",
        "",
        "export default defineQuotas({",
        "  meters: { runs: { per: 'day' } },",
        "  plans: { free: { runs: 2 }, pro: { runs: null } },",
        "  plan: subject => subject.startsWith('pro-') ? 'pro' : 'free',",
        "})",
        "",
      ].join("\n"),
      "server/routes/run.post.ts": [
        "import { sql } from 'drizzle-orm'",
        "import { db } from 'vite-hub/database'",
        "import { defineEventHandler } from 'vite-hub/server'",
        "import { quotas } from 'vite-hub/quotas'",
        "",
        "export default defineEventHandler(async (event) => {",
        "  const [error, hold] = await quotas.reserve(event.req.headers.get('x-user'), { runs: 1 })",
        "  if (error) throw error",
        "  await using _ = hold",
        "  const when = event.req.headers.get('x-when') === 'false' ? sql`1 = 0` : undefined",
        "  try {",
        "    await db.batch([...hold.statements({ when })])",
        "  }",
        "  catch (cause) {",
        "    throw quotas.aborted(cause) ?? cause",
        "  }",
        "  return { ok: true }",
        "})",
        "",
      ].join("\n"),
    })
    process.chdir(root)
    process.env.PATH = `${join(import.meta.dirname, "../node_modules/.bin")}${delimiter}${path}`
    const port = await freePort()
    const publicUrl = `http://127.0.0.1:${port}`
    const app = () => vitehub({ console: true, host: "node", publicUrl })
    const ci = await consoleTestKey("CI")

    const generate = await runCli(root, app(), ["database", "generate"])
    expect(generate.stderr).toBe("")
    expect(generate.exitCode).toBe(0)
    const migrations = join(root, "server/databases/default/migrations")
    const migration = (await readdir(migrations)).find(file => /^\d{14}_/.test(file))!
    const sql = await readFile(join(migrations, migration, "migration.sql"), "utf8")
    expect(sql.match(/CREATE TABLE `\w+`/g)?.sort()).toEqual(["CREATE TABLE `vitehub_quota_holds`", "CREATE TABLE `vitehub_quota_usage`"])
    expect(sql).toContain("vitehub_quota_holds_when")
    expect(await readFile(join(root, ".vitehub/quotas.d.ts"), "utf8")).toContain("interface QuotasRegister {\n    dialect: \"sqlite\"")
    const migrate = await runCli(root, app(), ["database", "migrate"])
    expect(migrate.stderr).toBe("")
    expect(migrate.exitCode).toBe(0)

    const { nitro } = (await import("nitro/vite" as string)) as { nitro: () => unknown }
    const builder = await createBuilder({ cacheDir: `${root}.vite-cache`, logLevel: "silent", plugins: [app(), nitro() as never], root } as never)
    await builder.buildApp()
    const consolePlugin = await readFile(resolveGeneratedConsoleApp(root), "utf8")
    expect(consolePlugin).toMatch(/installConsoleSections\([^)]*"quotas"/)
    expect(consolePlugin).toContain('"operation":"quotas.list"')

    const server = await startBuiltServer(root, ci.env, { port })
    try {
      const call = async <T>(operation: string, input: unknown): Promise<T> => {
        const signed = await signedRpcRequest({ input, key: ci.key, operation, url: `${publicUrl}/_vitehub/rpc` })
        const response = await server.fetch(new URL(signed.url).pathname, { body: await signed.text(), headers: signed.headers, method: "POST" })
        const body = await operationRpcResponseResult(response) as { code?: string, message?: string, ok: boolean, value: T }
        if (!body.ok) throw new Error(`${operation} failed: ${body.code} ${body.message}`)
        return body.value
      }
      const run = (user: string, headers: Record<string, string> = {}) => server.fetch("/run", { headers: { "x-user": user, ...headers }, method: "POST" })

      const aborted = await run("user-1", { "x-when": "false" })
      expect(aborted.status).toBe(409)
      expect(await aborted.text()).toContain("QUOTAS_ABORTED")
      expect((await run("user-1")).status).toBe(200)
      expect((await run("user-1")).status).toBe(200)
      const refused = await run("user-1")
      expect(refused.status).toBe(429)
      expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0)
      expect((await run("pro-1")).status).toBe(200)

      expect(await call("quotas.list", {})).toEqual([
        expect.objectContaining({ subject: "user-1", meter: "runs", used: 2 }),
        expect.objectContaining({ subject: "pro-1", meter: "runs", used: 1 }),
      ])
      expect(await call("quotas.read", { subject: "user-1" })).toMatchObject({ plan: "free", meters: { runs: { used: 2, limit: 2, remaining: 0 } } })

      vi.stubEnv(`VITEHUB_CONSOLE_PRIVATE_KEY_${ci.key.name}`, ci.key.privateKey)
      vi.stubEnv("CI", "true")
      onTestFinished(() => {
        vi.unstubAllEnvs()
      })
      const url = `http://127.0.0.1:${server.port}`
      const table = await runCli(root, app(), ["quotas", "list", "--url", url])
      expect(table.stderr).toBe("")
      expect(table.stdout).toMatch(/^SUBJECT +METER +WINDOW +USED$/m)
      const read = await runCli(root, app(), ["quotas", "read", "user-1", "--url", url])
      expect(read.stderr).toBe("")
      expect(read.stdout).toMatch(/^runs +2 +2 +0 +\d{4}-\d{2}-\d{2}T.*Z$/m)
      const reset = await runCli(root, app(), ["quotas", "reset", "user-1", "runs", "--yes", "--url", url])
      expect(reset.stderr).toBe("")
      expect(reset.exitCode).toBe(0)
      expect((await run("user-1")).status).toBe(200)
    }
    finally {
      await server.close()
    }
  }, 240_000)
})

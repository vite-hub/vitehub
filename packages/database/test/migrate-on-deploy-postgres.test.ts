import { randomUUID } from "node:crypto"
import { join } from "node:path"

import postgres from "postgres"
import { afterEach, describe, expect, it, vi } from "vitest"

import { resolveDBViteConfig } from "../src/config.ts"
import { installMigrateOnDeploy, migratePostgresOnDeploy } from "../src/internal/migrate-on-deploy.ts"
import { tempDir, testDir, writeMigrations } from "./support/temp.ts"

import type { DatabaseBuildOptions } from "../src/types.ts"

const url = process.env.VITEHUB_TEST_POSTGRES_URL

async function createDatabase(admin: postgres.Sql, name: string) {
  await admin`create database ${admin(name)}`
  const target = new URL(url!)
  target.pathname = `/${name}`
  return target.href
}

afterEach(() => {
  vi.restoreAllMocks()
})

async function postgresProject(options: DatabaseBuildOptions = { dialect: "postgresql" }) {
  const rootDir = await tempDir(".migrate-on-deploy-", testDir)
  await writeMigrations(join(rootDir, "server/databases/default/migrations"), {
    "20260101000000_init": "CREATE TABLE \"deploy_notes\" (\"id\" serial PRIMARY KEY, \"title\" text NOT NULL);\n",
  })
  return resolveDBViteConfig(options, rootDir, { implicitDefault: true })!
}

function buildBefore(preset: string, config: Awaited<ReturnType<typeof postgresProject>>) {
  const hooks: Record<string, () => unknown> = {}
  const update = installMigrateOnDeploy({
    hooks: { hook: (name: string, callback: () => unknown) => { hooks[name] = callback } },
    options: { commands: { deploy: "npx wrangler deploy --config ./server/wrangler.json" }, output: { dir: "/app/.output", serverDir: "/app/.output/server" }, preset },
  }, () => ({ bindings: [], config }))
  return { compiled: hooks.compiled!, update }
}

describe("migrateOnDeploy for Postgres", () => {
  it.each(["vercel", "cloudflare-module"])("builds for %s and keeps the deploy command", async (preset) => {
    const { update } = buildBefore(preset, await postgresProject())
    expect(update).not.toThrow()
  })

  it("rejects PGlite, and a SQLite database on Vercel", async () => {
    expect(buildBefore("vercel", await postgresProject({ dialect: "postgresql", driver: "pglite" })).update).toThrow(expect.objectContaining({ code: "DATABASE_MIGRATE_ON_DEPLOY_UNSUPPORTED" }))
    expect(buildBefore("vercel", await postgresProject({ dialect: "sqlite" })).update).toThrow(expect.objectContaining({
      code: "DATABASE_MIGRATE_ON_DEPLOY_UNSUPPORTED",
      why: expect.stringContaining("A Vercel build migrates only Postgres databases."),
    }))
  })

  it("stops before migrating when only a different Postgres server is configured for Supabase", async () => {
    const config = await postgresProject({ dialect: "postgresql", driver: "supabase" })
    await expect(migratePostgresOnDeploy(config, { VITEHUB_MIGRATE_ON_DEPLOY: "1", PGHOST: "localhost" })).rejects.toMatchObject({
      code: "DATABASE_MIGRATE_ON_DEPLOY_URL_MISSING",
    })
  })

  it("migrates only in a deploy build", async () => {
    const config = await postgresProject()
    await expect(migratePostgresOnDeploy(config, {})).resolves.toBeUndefined()
    await expect(migratePostgresOnDeploy(config, { VERCEL: "1", VERCEL_ENV: "preview" })).resolves.toBeUndefined()
    await expect(migratePostgresOnDeploy(config, { VERCEL: "1", VERCEL_ENV: "production", VITEHUB_MIGRATE_ON_DEPLOY: "0" })).resolves.toBeUndefined()
  })

  it.each([
    { VITEHUB_MIGRATE_ON_DEPLOY: "1" },
    { VERCEL: "1", VERCEL_ENV: "production" },
  ])("stops a deploy build without a migration URL: %o", async (env) => {
    await expect(migratePostgresOnDeploy(await postgresProject(), env)).rejects.toMatchObject({
      code: "DATABASE_MIGRATE_ON_DEPLOY_URL_MISSING",
      why: expect.stringContaining("\"default\""),
    })
  })

  it.skipIf(!url).each(["connection.url", "supabase"])("applies pending migrations once to the %s database even with PGDATABASE set", async (source) => {
    const admin = postgres(url!, { max: 1, onnotice: () => {} })
    const name = `vitehub_mod_${randomUUID().replaceAll("-", "")}`
    const fallbackName = `${name}_fallback`
    let sql: postgres.Sql | undefined
    let fallback: postgres.Sql | undefined
    try {
      const targetUrl = await createDatabase(admin, name)
      const fallbackUrl = await createDatabase(admin, fallbackName)
      sql = postgres(targetUrl, { max: 1, onnotice: () => {} })
      fallback = postgres(fallbackUrl, { max: 1, onnotice: () => {} })
      const config = await postgresProject(source === "supabase"
        ? { dialect: "postgresql", driver: "supabase" }
        : { dialect: "postgresql", connection: { url: targetUrl } })
      const env = { VITEHUB_MIGRATE_ON_DEPLOY: "1", PGDATABASE: fallbackName, SUPABASE_DB_URL: source === "supabase" ? targetUrl : fallbackUrl }
      const log = vi.fn()
      await migratePostgresOnDeploy(config, env, log)
      expect(await sql`select count(*)::int as count from deploy_notes`).toEqual([{ count: 0 }])
      await migratePostgresOnDeploy(config, env, log)
      expect(await sql`select count(*)::int as count from drizzle.__drizzle_migrations`).toEqual([{ count: 1 }])
      expect(await fallback`select to_regclass('deploy_notes') as name`).toEqual([{ name: null }])
    }
    finally {
      try {
        await Promise.all([sql?.end(), fallback?.end()])
        await admin`drop database if exists ${admin(fallbackName)} with (force)`
        await admin`drop database if exists ${admin(name)} with (force)`
      }
      finally {
        await admin.end()
      }
    }
  })
})

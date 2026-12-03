import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"

import { connectPostgres } from "../src/internal/migration-plan.ts"

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { force: true, recursive: true })
})

function createProject(driver: { packageJson: Record<string, unknown>, file: string, source: string }): string {
  const root = mkdtempSync(join(tmpdir(), "vitehub-cli-postgres-"))
  roots.push(root)
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "app", private: true }))
  const dir = join(root, "node_modules", "postgres")
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "postgres", ...driver.packageJson }))
  writeFileSync(join(dir, driver.file), driver.source)
  return root
}

describe("CLI postgres.js loading", () => {
  it("opens a client with the ESM-only postgres.js 4, whose require() returns { default, PostgresError }", () => {
    const root = createProject({
      packageJson: { version: "4.2.0", type: "module", exports: { default: "./index.js" } },
      file: "index.js",
      source: "export class PostgresError extends Error {}\nexport default function postgres(url, options) { return { driver: 4, url, options } }\n",
    })

    expect(connectPostgres({ url: "postgres://localhost/app" }, root, {})).toMatchObject({ driver: 4, url: "postgres://localhost/app", options: { max: 1 } })
  })

  it("opens a client with postgres.js 3", () => {
    const root = createProject({
      packageJson: { version: "3.4.10", main: "index.cjs" },
      file: "index.cjs",
      source: "module.exports = function postgres(url, options) { return { driver: 3, url, options } }\n",
    })

    expect(connectPostgres({ url: "postgres://localhost/app" }, root, {})).toMatchObject({ driver: 3, url: "postgres://localhost/app", options: { max: 1 } })
  })
})

import { execFile } from "node:child_process"
import { existsSync } from "node:fs"
import { readdir } from "node:fs/promises"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { promisify } from "node:util"

import { createClient } from "@libsql/client"

import { describe, expect, it, onTestFinished } from "vitest"

import { resolveLocalSqliteUrl } from "../src/runtime/local-url.ts"
import { resolveLocalSqlitePath } from "../src/runtime/local-path.ts"
import { tempDir, testDir } from "./support/temp.ts"

const execFileAsync = promisify(execFile)

it.each(["libsql://test.invalid/db", "https://test.invalid/db", "ws://test.invalid/db", "wss://test.invalid/db", ":memory:", "file::memory:", "file::memory:?cache=shared"])("does not create local directories for %s", async (url) => {
  const dir = await tempDir(".local-url-", testDir)
  const { stdout } = await execFileAsync(process.execPath, ["--input-type=module", "--eval", [
    `import { resolveLocalSqliteUrl } from ${JSON.stringify(new URL("../src/runtime/local-url.ts", import.meta.url).href)}`,
    `console.log(resolveLocalSqliteUrl(${JSON.stringify(url)}))`,
  ].join("\n")], { cwd: dir })
  expect(stdout.trim()).toBe(url)
  expect(await readdir(dir)).toEqual([])
})

it.each(["file", "FILE", "localhost"])("prepares the decoded path of a %s URL for libSQL", async (scheme) => {
  const dir = await tempDir(".local-url-", testDir)
  const databaseFile = join(dir, "space in directory", "sqlite.db")
  const fileUrl = pathToFileURL(databaseFile)
  const url = scheme === "localhost" ? `file://localhost${fileUrl.pathname}` : fileUrl.href.replace(/^file:/, `${scheme}:`)
  resolveLocalSqliteUrl(url)
  const client = createClient({ url })
  onTestFinished(() => client.close())
  expect((await client.execute("SELECT 1 AS value")).rows[0]).toMatchObject({ value: 1 })
  expect(existsSync(databaseFile)).toBe(true)
})

describe("resolveLocalSqlitePath", () => {
  it("strips the complete file scheme, including localhost URLs", () => {
    expect(resolveLocalSqlitePath("FILE:folder%20with%20spaces/sqlite.db?mode=rwc")).toBe("folder with spaces/sqlite.db")
    expect(resolveLocalSqlitePath("file://localhost/tmp/vitehub/database.sqlite?mode=rwc")).toBe("/tmp/vitehub/database.sqlite")
    expect(resolveLocalSqlitePath("file:/tmp/vitehub/database.sqlite")).toBe("/tmp/vitehub/database.sqlite")
  })
})

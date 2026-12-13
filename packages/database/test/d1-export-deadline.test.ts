import { createServer } from "node:http"
import type { RequestListener } from "node:http"
import type { AddressInfo } from "node:net"
import { mkdtemp, readdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, describe, expect, it } from "vitest"

import { databaseErrorDiagnostics } from "../src/error-diagnostics.ts"
import { exportDatabase } from "../src/internal/export.ts"

import type { ResolvedDrizzleDatabaseConfig } from "../src/types.ts"

const tempDirs: string[] = []
const closeTasks: Array<() => Promise<void>> = []

afterEach(async () => {
  await Promise.all(closeTasks.splice(0).map(close => close()))
  await Promise.all(tempDirs.splice(0).map(dir => rm(dir, { force: true, recursive: true })))
})

async function startStub(handler: RequestListener) {
  const server = createServer(handler)
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", () => resolve()))
  const { port } = server.address() as AddressInfo
  closeTasks.push(async () => {
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
  })
  return `http://127.0.0.1:${port}`
}

function createDatabaseConfig(rootDir: string): ResolvedDrizzleDatabaseConfig {
  return {
    cloudflare: { binding: "DB", databaseId: "db-uuid", migrationsDir: "migrations" },
    dialect: "sqlite",
    generatedSchemaFile: join(rootDir, "schema.ts"),
    migrationsDir: join(rootDir, "migrations"),
    mode: "default",
    name: "default",
    orm: "drizzle",
  }
}

function rewriteCloudflareFetch(baseUrl: string): typeof fetch {
  return (input, init) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
    const rewritten = raw.startsWith("https://api.cloudflare.com")
      ? `${baseUrl}${raw.slice("https://api.cloudflare.com".length)}`
      : raw
    return fetch(rewritten, init)
  }
}

describe("D1 export deadline", () => {
  it("aborts a stalled status JSON body, throws a phase-specific diagnostic, and leaves no output file", async () => {
    let statusAborted = false
    let markAborted!: () => void
    const aborted = new Promise<void>((resolve) => { markAborted = resolve })

    const baseUrl = await startStub((req, res) => {
      if (req.url?.endsWith("/d1/database/db-uuid/export")) {
        res.writeHead(200, { "content-type": "application/json" })
        res.write("{\"success\":true,\"result\":")
        res.on("close", () => {
          if (!res.writableEnded) {
            statusAborted = true
            markAborted()
          }
        })
        return
      }
      res.writeHead(404).end()
    })

    const rootDir = await mkdtemp(join(tmpdir(), "vitehub-d1-export-status-"))
    tempDirs.push(rootDir)
    const output = join(rootDir, "d1.sql")

    const error = await exportDatabase(createDatabaseConfig(rootDir), {
      env: { CLOUDFLARE_ACCOUNT_ID: "account-1", CLOUDFLARE_API_TOKEN: "token-1" },
      fetch: rewriteCloudflareFetch(baseUrl),
      output,
      projectRoot: rootDir,
      remote: true,
      spawn: async () => ({ exitCode: 0 }),
      timeoutMs: 120,
    }).catch((caught: unknown) => caught)

    expect(databaseErrorDiagnostics.DATABASE_EXPORT_FAILED.is(error)).toBe(true)
    if (!databaseErrorDiagnostics.DATABASE_EXPORT_FAILED.is(error)) throw new Error("expected DATABASE_EXPORT_FAILED")
    expect(error.message).toMatch(/timed out during status polling/i)
    await aborted
    expect(statusAborted).toBe(true)
    await expect(readdir(rootDir)).resolves.toEqual([])
  })

  it("aborts a stalled export download stream, throws a phase-specific diagnostic, and cleans up partial files", async () => {
    let downloadAborted = false
    let markAborted!: () => void
    const aborted = new Promise<void>((resolve) => { markAborted = resolve })

    let baseUrl = ""
    baseUrl = await startStub((req, res) => {
      if (req.url?.endsWith("/d1/database/db-uuid/export")) {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify({
          result: { result: { signed_url: `${baseUrl}/dump.sql` }, status: "complete" },
          success: true,
        }))
        return
      }
      if (req.url === "/dump.sql") {
        res.writeHead(200, { "content-type": "application/sql" })
        res.write("PRAGMA defer_foreign_keys=TRUE;\n")
        res.on("close", () => {
          if (!res.writableEnded) {
            downloadAborted = true
            markAborted()
          }
        })
        return
      }
      res.writeHead(404).end()
    })

    const rootDir = await mkdtemp(join(tmpdir(), "vitehub-d1-export-download-"))
    tempDirs.push(rootDir)
    const output = join(rootDir, "d1.sql")

    const error = await exportDatabase(createDatabaseConfig(rootDir), {
      env: { CLOUDFLARE_ACCOUNT_ID: "account-1", CLOUDFLARE_API_TOKEN: "token-1" },
      fetch: rewriteCloudflareFetch(baseUrl),
      output,
      projectRoot: rootDir,
      remote: true,
      spawn: async () => ({ exitCode: 0 }),
      timeoutMs: 120,
    }).catch((caught: unknown) => caught)

    expect(databaseErrorDiagnostics.DATABASE_EXPORT_FAILED.is(error)).toBe(true)
    if (!databaseErrorDiagnostics.DATABASE_EXPORT_FAILED.is(error)) throw new Error("expected DATABASE_EXPORT_FAILED")
    expect(error.message).toMatch(/timed out during export download/i)
    await aborted
    expect(downloadAborted).toBe(true)
    await expect(readdir(rootDir)).resolves.toEqual([])
  })
})

import { createWriteStream, existsSync } from "node:fs"
import { link, mkdir, mkdtemp, open, readdir, readFile, rm } from "node:fs/promises"
import { Readable } from "node:stream"
import { pipeline } from "node:stream/promises"
import { setTimeout as sleep } from "node:timers/promises"

import { abortable } from "@vite-hub/internal/abort"
import { isRecord } from "@vite-hub/internal/object"
import { basename, dirname, join, resolve } from "pathe"

import { resolveConfigValue } from "../config-value.ts"
import { databaseErrorDiagnostics } from "../error-diagnostics.ts"
import { localSqliteUrl, resolveLocalSqlitePath } from "../runtime/local-path.ts"
import { createD1Query } from "./d1-migrations.ts"
import { resolvePostgresTarget, withoutCredentials } from "./migration-plan.ts"
import { quoteIdentifier } from "./migration-sql.ts"

import type { FileHandle } from "node:fs/promises"

import type { ResolvedDrizzleDatabaseConfig } from "../types.ts"
import type { D1Query } from "./d1-migrations.ts"

/** Where `vitehub database export`, `seed`, `sql`, and `drop` reach a database. Only `local` and `pglite` are on this machine. */
export type ExportTarget =
  | { kind: "local", path: string }
  | { kind: "libsql", authToken?: string, url: string }
  | { kind: "d1", accountId?: string, databaseId?: string, databaseName?: string, token?: string }
  | { kind: "d1-proxy", token?: string, url?: string }
  | { kind: "pglite", path: string }
  | { kind: "postgres", url?: string }

type ExportFailure = (problem: string) => Error

interface ExportOptions {
  env: NodeJS.ProcessEnv
  fetch?: typeof fetch
  output: string
  projectRoot: string
  remote: boolean
  signal?: AbortSignal
  spawn: (command: string, args: string[], options?: { cwd?: string, env?: NodeJS.ProcessEnv, stderr?: "inherit" | "pipe", stdout?: "inherit" | "pipe" }) => Promise<{ exitCode: number | null }>
  timeoutMs?: number
}

/** Resolves the target of `vitehub database export`, `seed`, `sql`, and `drop` with the same connection rules as `vitehub database migrate`. */
export function resolveExportTarget(database: ResolvedDrizzleDatabaseConfig, { env, projectRoot, remote }: Pick<ExportOptions, "env" | "projectRoot" | "remote">): ExportTarget {
  if (database.dialect === "postgresql") {
    return resolvePostgresTarget(database, { env, projectRoot })
  }
  const cloudflare = database.cloudflare
  if (cloudflare?.http && typeof cloudflare.http === "object") {
    return { kind: "d1-proxy", token: resolveConfigValue(cloudflare.http.authToken, env)?.trim() || undefined, url: resolveConfigValue(cloudflare.http.url, env)?.trim() || undefined }
  }
  const url = resolveConfigValue(database.connection?.url, env)?.trim() || localSqliteUrl(database.name)
  const isLibsql = /^(?:libsql:|https?:|wss?:)/i.test(url)
  if (cloudflare && (cloudflare.http || (remote && !isLibsql))) {
    return {
      accountId: env.CLOUDFLARE_ACCOUNT_ID?.trim() || undefined,
      databaseId: resolveConfigValue(cloudflare.databaseId, env)?.trim() || undefined,
      databaseName: resolveConfigValue(cloudflare.databaseName, env)?.trim() || undefined,
      kind: "d1",
      token: env.CLOUDFLARE_API_TOKEN?.trim() || undefined,
    }
  }
  if (isLibsql) return { authToken: resolveConfigValue(database.connection?.authToken, env) || undefined, kind: "libsql", url }
  return { kind: "local", path: url === ":memory:" ? url : resolve(projectRoot, resolveLocalSqlitePath(url)) }
}

/** Names the target without credentials. */
export function describeExportTarget(target: ExportTarget, projectRoot: string): string {
  switch (target.kind) {
    case "local":
      return `local SQLite ${target.path.startsWith(`${projectRoot}/`) ? target.path.slice(projectRoot.length + 1) : target.path}`
    case "libsql":
      return `libSQL ${withoutCredentials(target.url)}`
    case "d1":
      return target.databaseId ? `Cloudflare D1 ${target.databaseId}` : `Cloudflare D1 "${target.databaseName ?? "(no database id or name)"}"`
    case "d1-proxy":
      return `D1 HTTP proxy ${withoutCredentials(target.url ?? "")}`
    case "pglite":
      return `PGlite ${target.path.startsWith(`${projectRoot}/`) ? target.path.slice(projectRoot.length + 1) : target.path}`
    case "postgres":
      return target.url ? `Postgres ${withoutCredentials(target.url)}` : "Postgres from the PG* environment variables"
  }
}

/**
 * Writes a SQL dump of one database to `options.output`. SQLite, libSQL, and D1 dumps use the format of
 * `wrangler d1 export`, so `wrangler d1 execute --file` and `sqlite3` can both restore them. Throws with the problem.
 */
export async function exportDatabase(database: ResolvedDrizzleDatabaseConfig, options: ExportOptions): Promise<ExportTarget> {
  const fail: ExportFailure = problem => databaseErrorDiagnostics.DATABASE_EXPORT_FAILED({ database: database.name, problem })
  const target = resolveExportTarget(database, options)
  const description = describeExportTarget(target, options.projectRoot)
  if (target.kind === "pglite") {
    throw fail(`It uses ${description}, which \`vitehub database export\` cannot read yet. To export a Postgres server, set \`connection.url\` or the PG* variables, and add \`--remote\`.`)
  }
  if (target.kind === "local" && options.remote) {
    throw fail(`It uses ${description}, which is not remote. Remove \`--remote\`, or set the remote \`connection.url\` in the environment or with \`--stage\`.`)
  }
  if (target.kind !== "local" && !options.remote) {
    throw fail(`It uses ${description}. Add \`--remote\` to export a database that is not a local file.`)
  }
  if (existsSync(options.output)) throw fail(`The output file exists: ${options.output}`)
  await mkdir(dirname(options.output), { recursive: true })
  const partialDirectory = await mkdtemp(join(dirname(options.output), `.${basename(options.output)}.partial-`))
  const partial = join(partialDirectory, basename(options.output))
  try {
    switch (target.kind) {
      case "local":
        if (target.path === ":memory:") throw fail("It uses an in-memory SQLite URL, which a separate process cannot read. Use a file-backed SQLite URL.")
        if (!existsSync(target.path)) throw fail(`The local SQLite file does not exist: ${target.path}. Run \`vitehub database migrate\` to create it.`)
        await dumpLibsql({ url: `file:${target.path}` }, partial, fail)
        break
      case "libsql":
        await dumpLibsql({ authToken: target.authToken, url: target.url }, partial, fail)
        break
      case "d1-proxy":
        await writeSqliteDump(createD1Query({ proxy: { token: target.token, url: target.url } }, fail, options.fetch), partial, fail)
        break
      case "d1":
        await exportD1(target, partial, options, fail, await createsVirtualTables(database.migrationsDir))
        break
      case "postgres":
        await exportPostgres(target, partial, options, fail)
        break
    }
    try {
      await link(partial, options.output)
    }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") throw fail(`The output file exists: ${options.output}`)
      throw error
    }
  }
  finally {
    await rm(partialDirectory, { force: true, recursive: true })
  }
  return target
}

async function dumpLibsql(config: { authToken?: string, url: string }, file: string, fail: ExportFailure) {
  const { createClient } = await import("@libsql/client")
  const client = createClient(config)
  try {
    const transaction = await client.transaction("read")
    try {
      await writeSqliteDump(async sql => (await transaction.execute(sql)).rows, file, fail, true)
    }
    finally {
      transaction.close()
    }
  }
  finally {
    client.close()
  }
}

const pageSize = 500
const writeBufferChars = 64 * 1024

interface BufferedWriter {
  flush: () => Promise<void>
  push: (text: string) => boolean
  write: (text: string) => Promise<void>
}

function createBufferedWriter(handle: FileHandle): BufferedWriter {
  let chunks: string[] = []
  let bufferedChars = 0

  const flush = async () => {
    if (chunks.length === 0) return
    const data = Buffer.from(chunks.join(""), "utf8")
    chunks = []
    bufferedChars = 0
    let written = 0
    while (written < data.byteLength) {
      const { bytesWritten } = await handle.write(data, written, data.byteLength - written)
      written += bytesWritten
    }
  }

  const push = (text: string) => {
    chunks.push(text)
    bufferedChars += text.length
    return bufferedChars >= writeBufferChars
  }

  const write = async (text: string) => {
    if (push(text)) await flush()
  }

  return { flush, push, write }
}

async function writeSqliteDump(query: D1Query, file: string, fail: ExportFailure, inTransaction = false): Promise<void> {
  const handle = await open(file, "wx")
  try {
    const writer = createBufferedWriter(handle)
    await writer.write("PRAGMA defer_foreign_keys=TRUE;\n")
    const tableList = await query("PRAGMA table_list")
    const kinds = new Map(tableList
      .filter(row => field(row, "schema", 0) === "main")
      .map(row => [String(field(row, "name", 1)), { type: String(field(row, "type", 2)), withoutRowid: Number(field(row, "wr", 4)) === 1 }]))
    const objects = (await query("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY rowid"))
      .map(row => ({ name: String(field(row, "name", 1)), sql: String(field(row, "sql", 3)), table: String(field(row, "tbl_name", 2)), type: String(field(row, "type", 0)) }))
    const skipped = (table: string) => /^(?:sqlite_|_cf_)/i.test(table) || kinds.get(table)?.type === "shadow"
    for (const object of objects) {
      if (object.type !== "table" || skipped(object.name)) continue
      if (kinds.get(object.name)?.type === "virtual" && isContentlessFts5(object.sql)) {
        throw fail(`Cannot export contentless FTS5 table ${quoteIdentifier(object.name)} without losing its search index. Use a SQLite backup that preserves FTS shadow tables.`)
      }
      await writer.write(`${object.sql};\n`)
      await writeRows(query, object.name, kinds.get(object.name), isFts5(object.sql), writer, inTransaction)
    }
    if (objects.some(object => object.type === "table" && object.name === "sqlite_sequence")) {
      await writer.write("DELETE FROM sqlite_sequence;\n")
      for (const row of await query("SELECT quote(name), quote(seq) FROM sqlite_sequence")) {
        await writer.write(`INSERT INTO "sqlite_sequence" VALUES(${field(row, "quote(name)", 0)},${field(row, "quote(seq)", 1)});\n`)
      }
    }
    for (const object of objects) {
      if (object.type === "table" || skipped(object.table)) continue
      await writer.write(`${object.sql};\n`)
    }
    await writer.flush()
  }
  finally {
    await handle.close()
  }
}

function sqlTokens(sql: string): string[] {
  return (sql.match(/'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]|--[^\r\n]*|\/\*[\s\S]*?\*\/|\w+|[^\s]/g) ?? [])
    .filter(token => !token.startsWith("--") && !token.startsWith("/*"))
    .map(token => (/^['"`[]/.test(token) ? token.slice(1, -1) : token).toLowerCase())
}

function isFts5(sql: string): boolean {
  const tokens = sqlTokens(sql)
  return tokens.some((token, index) => token === "using" && tokens[index + 1] === "fts5")
}

function isContentlessFts5(sql: string): boolean {
  const tokens = sqlTokens(sql)
  return isFts5(sql) && tokens.some((token, index) => token === "content" && tokens[index + 1] === "=" && tokens[index + 2] === "")
}

async function writeRows(query: D1Query, table: string, kind: { type: string, withoutRowid: boolean } | undefined, fts5: boolean, writer: BufferedWriter, inTransaction: boolean) {
  const info = await query(`PRAGMA table_xinfo(${quoteIdentifier(table)})`)
  const columns = info.filter(row => Number(field(row, "hidden", 6)) === 0).map(row => String(field(row, "name", 1)))
  if (!columns.length) return
  const rowid = kind && !kind.withoutRowid ? ["_rowid_", "rowid", "oid"].find(name => !info.some(row => String(field(row, "name", 1)).toLowerCase() === name)) : undefined
  if (rowid) {
    const primaryKey = info.filter(row => Number(field(row, "pk", 5)) > 0)
    const aliasesRowid = primaryKey.length === 1 && String(field(primaryKey[0], "type", 2)).toUpperCase() === "INTEGER"
      && !(await query(`PRAGMA index_list(${quoteIdentifier(table)})`)).some(row => field(row, "origin", 3) === "pk")
    if (!aliasesRowid) columns.unshift(rowid)
  }
  const values = columns.map((column, index) => {
    const name = quoteIdentifier(column)
    return `CASE WHEN typeof(${name}) = 'text' AND instr(${name}, char(0)) > 0 THEN 'CAST(X''' || hex(${name}) || ''' AS TEXT)' WHEN typeof(${name}) = 'real' AND ${name} = 1e999 THEN '1e999' WHEN typeof(${name}) = 'real' AND ${name} = -1e999 THEN '-1e999' ELSE quote(${name}) END AS c${index}`
  }).join(", ")
  const columnCount = columns.length
  const columnKeys = columns.map((_, index) => `c${index}`)
  const insert = `INSERT INTO ${quoteIdentifier(table)} (${columns.map(quoteIdentifier).join(",")}) VALUES(`
  const writePage = async (rows: unknown[], offset: number) => {
    for (const row of rows) {
      let line = insert
      if (Array.isArray(row)) {
        for (let index = 0; index < columnCount; index++) {
          if (index > 0) line += ","
          const value = row[index + offset]
          if (value !== null && value !== undefined) line += String(value)
        }
      }
      else if (isRecord(row)) {
        for (let index = 0; index < columnCount; index++) {
          if (index > 0) line += ","
          const key = columnKeys[index]!
          const value = Object.hasOwn(row, key) ? row[key] : undefined
          if (value !== null && value !== undefined) line += String(value)
        }
      }
      else {
        for (let index = 1; index < columnCount; index++) line += ","
      }
      line += ");\n"
      if (writer.push(line)) await writer.flush()
    }
  }
  const pageRowid = kind?.type === "table" || fts5 ? rowid : undefined
  if (!pageRowid && !inTransaction) {
    await writePage(await query(`SELECT ${values} FROM ${quoteIdentifier(table)}`), 0)
    return
  }
  let after: string | undefined
  let offset = 0
  for (;;) {
    const rows = await query(pageRowid
      ? `SELECT quote(${quoteIdentifier(pageRowid)}) AS k, ${values} FROM ${quoteIdentifier(table)}${after === undefined ? "" : ` WHERE ${quoteIdentifier(pageRowid)} > ${after}`} ORDER BY ${quoteIdentifier(pageRowid)} LIMIT ${pageSize}`
      : `SELECT ${values} FROM ${quoteIdentifier(table)} LIMIT ${pageSize} OFFSET ${offset}`)
    await writePage(rows, pageRowid ? 1 : 0)
    if (rows.length < pageSize) return
    if (pageRowid) after = String(field(rows.at(-1), "k", 0))
    else offset += rows.length
  }
}

function field(row: unknown, key: string, index: number): unknown {
  if (Array.isArray(row)) return row[index]
  return row && typeof row === "object" ? (row as Record<string, unknown>)[key] : undefined
}

interface CloudflareEnvelope {
  errors?: Array<{ message?: string }>
  result?: unknown
  success?: boolean
}

interface D1ExportPoll {
  at_bookmark?: string
  error?: string
  result?: { signed_url?: string }
  status?: "active" | "complete" | "error"
}

const defaultD1ExportTimeoutMs = 10 * 60 * 1000

type CloudflareApi = (path: string, init?: { body?: unknown, method?: string, signal?: AbortSignal }) => Promise<unknown>

function readCloudflareEnvelope(value: unknown): CloudflareEnvelope | undefined {
  if (!isRecord(value)) return undefined
  const errors = Array.isArray(value.errors)
    ? value.errors.filter(isRecord).map(entry => ({ message: typeof entry.message === "string" ? entry.message : undefined }))
    : undefined
  return {
    errors,
    result: value.result,
    success: typeof value.success === "boolean" ? value.success : undefined,
  }
}

/** Calls the Cloudflare API of the target account. Throws with the HTTP status and the API messages, without the token. */
export function cloudflareApi(
  target: Pick<Extract<ExportTarget, { kind: "d1" }>, "accountId" | "token">,
  request: typeof fetch = fetch,
  fail: ExportFailure = problem => new Error(problem),
  defaultSignal?: AbortSignal,
): CloudflareApi {
  return async (path, init = {}) => {
    const signal = init.signal && defaultSignal
      ? AbortSignal.any([defaultSignal, init.signal])
      : (init.signal ?? defaultSignal)
    const response = await request(`https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(target.accountId!)}${path}`, {
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      headers: { "Authorization": `Bearer ${target.token}`, "Content-Type": "application/json" },
      method: init.method ?? "GET",
      ...(signal ? { signal } : {}),
    })
    let payload: CloudflareEnvelope | undefined
    try {
      payload = readCloudflareEnvelope(await abortable(signal, "The Cloudflare API request was aborted.", () => response.json()))
    }
    catch (error) {
      if (signal?.aborted) {
        await response.body?.cancel().catch(() => undefined)
        throw error
      }
      payload = undefined
    }
    if (!response.ok || payload?.success !== true) {
      const messages = (payload?.errors ?? []).map(error => error.message).filter(Boolean)
      throw fail(`The Cloudflare API returned HTTP ${response.status}${messages.length ? `: ${messages.join("; ")}` : ""}.`)
    }
    return payload.result
  }
}

/** The D1 database id of the target: `cloudflare.databaseId`, or the id of the D1 database named `cloudflare.databaseName`. */
export async function resolveD1DatabaseId(target: Extract<ExportTarget, { kind: "d1" }>, api: CloudflareApi, fail: ExportFailure = problem => new Error(problem)): Promise<string> {
  if (target.databaseId) return target.databaseId
  const listed = await api(`/d1/database?name=${encodeURIComponent(target.databaseName!)}`)
  const match = (Array.isArray(listed) ? listed as Array<{ name?: string, uuid?: string }> : []).find(database => database.name === target.databaseName)
  if (!match?.uuid) throw fail(`The Cloudflare account has no D1 database named "${target.databaseName}". Run \`vitehub provision run --host cloudflare\` or set \`cloudflare.databaseId\`.`)
  return match.uuid
}

/** Names the Cloudflare values that a D1 target lacks. Empty when it has them all. */
export function missingD1Credentials(target: Extract<ExportTarget, { kind: "d1" }>): string[] {
  return [
    !target.accountId && "`CLOUDFLARE_ACCOUNT_ID`",
    !target.token && "`CLOUDFLARE_API_TOKEN`",
    !target.databaseId && !target.databaseName && "`cloudflare.databaseId` or `cloudflare.databaseName`",
  ].filter(value => typeof value === "string")
}

async function createsVirtualTables(migrationsDir: string): Promise<boolean> {
  if (!existsSync(migrationsDir)) return false
  for (const file of await readdir(migrationsDir, { recursive: true })) {
    if (file.endsWith(".sql") && /\bCREATE\s+VIRTUAL\s+TABLE\b/i.test(await readFile(join(migrationsDir, file), "utf8"))) return true
  }
  return false
}

async function exportD1(target: Extract<ExportTarget, { kind: "d1" }>, file: string, options: ExportOptions, fail: ExportFailure, virtualTables: boolean) {
  const missing = missingD1Credentials(target)
  if (missing.length) throw fail(`ViteHub exports D1 with the Cloudflare API, which needs ${missing.join(" and ")}.`)
  const timeoutMs = options.timeoutMs ?? defaultD1ExportTimeoutMs
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw fail(`D1 export timeout must be a positive number of milliseconds, got ${timeoutMs}.`)
  }
  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort(new DOMException(`Cloudflare D1 export timed out after ${timeoutMs}ms.`, "TimeoutError"))
  }, timeoutMs)
  timer.unref?.()
  const onCallerAbort = () => controller.abort(options.signal!.reason)
  if (options.signal?.aborted) onCallerAbort()
  else options.signal?.addEventListener("abort", onCallerAbort, { once: true })

  const signal = controller.signal
  let phase: "database lookup" | "status polling" | "export download" | "table dump" = "database lookup"
  try {
    const request = options.fetch ?? fetch
    const api = cloudflareApi(target, request, fail, signal)
    const databaseId = await resolveD1DatabaseId(target, api, fail)
    if (virtualTables) {
      phase = "table dump"
      await writeSqliteDump(createD1Query({ accountId: target.accountId, databaseId, token: target.token }, fail, (input, init) => request(input, { ...init, signal })), file, fail)
      return
    }
    phase = "status polling"
    let bookmark: string | undefined
    let signedUrl: string | undefined
    const maxPolls = 600
    for (let attempt = 0; attempt < maxPolls; attempt++) {
      const poll = await api(`/d1/database/${encodeURIComponent(databaseId)}/export`, {
        body: { current_bookmark: bookmark, dump_options: { no_data: false, no_schema: false }, output_format: "polling" },
        method: "POST",
        signal,
      }) as D1ExportPoll | undefined
      if (poll?.status === "error") throw fail(`Cloudflare D1 export failed: ${poll.error ?? "unknown error"}.`)
      if (poll?.status === "complete") {
        signedUrl = poll.result?.signed_url
        if (!signedUrl) throw fail("Cloudflare D1 export completed without a download URL.")
        break
      }
      if (typeof poll?.at_bookmark !== "string" || !poll.at_bookmark.trim()) throw fail("Cloudflare D1 export returned a continuation without a bookmark.")
      bookmark = poll.at_bookmark
      if (attempt < maxPolls - 1) await sleep(1000, undefined, { signal })
    }
    if (!signedUrl) throw fail(`Cloudflare D1 export did not complete after ${maxPolls} polls.`)
    phase = "export download"
    const download = await request(signedUrl, { signal })
    if (!download.ok || !download.body) {
      await download.body?.cancel().catch(() => undefined)
      throw fail(`The D1 export download returned HTTP ${download.status}.`)
    }
    await pipeline(Readable.fromWeb(download.body), createWriteStream(file, { flags: "wx" }), { signal })
  }
  catch (error) {
    if (timedOut) throw fail(`Cloudflare D1 export timed out during ${phase} after ${timeoutMs}ms.`)
    if (options.signal?.aborted) throw fail(`Cloudflare D1 export was aborted during ${phase}.`)
    throw error
  }
  finally {
    clearTimeout(timer)
    options.signal?.removeEventListener("abort", onCallerAbort)
  }
}

async function exportPostgres(target: Extract<ExportTarget, { kind: "postgres" }>, file: string, options: ExportOptions, fail: ExportFailure) {
  const env = { ...options.env }
  const args = ["--no-owner", "--no-privileges", "--file", file]
  if (target.url) {
    const url = new URL(target.url)
    if (url.password) env.PGPASSWORD = decodeURIComponent(url.password)
    url.password = ""
    args.push("--dbname", url.href)
  }
  let exitCode: number | null
  try {
    ({ exitCode } = await options.spawn("pg_dump", args, { cwd: options.projectRoot, env, stderr: "inherit", stdout: "inherit" }))
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw fail("ViteHub exports Postgres with `pg_dump`, which is not on PATH. Install the PostgreSQL client tools.")
    throw error
  }
  if (exitCode !== 0) throw fail(`\`pg_dump\` failed with exit code ${exitCode ?? "unknown"}. See its output above.`)
}

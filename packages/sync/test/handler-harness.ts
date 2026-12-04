import { createClient } from "@libsql/client"
import { drizzle } from "drizzle-orm/libsql"

import { syncTables } from "../src/database.ts"
import { syncLiveRoute } from "../src/protocol.ts"
import { handleSyncLiveRequest, handleSyncRequest } from "../src/runtime.ts"

import type { InStatement } from "@libsql/client"
import type { SyncDatabase } from "../src/database.ts"
import type { SyncLivePull, SyncPullResponse, SyncPushResponse, SyncValues } from "../src/protocol.ts"
import type { SyncLiveServices, SyncServices } from "../src/runtime.ts"
import type { SyncDefinition, SyncUser } from "../src/types.ts"

export const origin = "https://app.test"
export const day = 86_400_000

export function teamsOf(user: SyncUser): string[] {
  const teams: unknown = user.teams
  return Array.isArray(teams) ? teams.filter((team): team is string => typeof team === "string") : []
}

export interface Held {
  cursor?: number
  scope?: string
  version?: string
  account?: string
}

export interface Caller {
  user: string | null
  teams?: readonly string[]
}

function callerHeaders(caller: Caller | string | null): Record<string, string> {
  const { user, teams } = typeof caller === "object" && caller !== null ? caller : { user: caller, teams: undefined }
  return { ...(user ? { "x-user": user } : {}), ...(teams ? { "x-teams": teams.join(",") } : {}) }
}

export async function createHarness<TTable, TRow, TArgs, TInputs>(options: {
  name: string
  ddl: readonly string[]
  definition: SyncDefinition<TTable, TRow, TArgs, string, TInputs>
  live?: SyncServices["live"]
  definitions?: Record<string, Pick<SyncDefinition, "~sync">>
}) {
  const client = createClient({ url: ":memory:" })
  await client.executeMultiple(`${[...syncTables, ...options.ddl].join(";\n")};`)
  const parameters: number[] = []
  const sqls: string[] = []
  let calls = 0
  const record = (statement: InStatement) => {
    sqls.push(typeof statement === "string" ? statement : statement.sql)
    if (typeof statement === "string") parameters.push(0)
    else parameters.push(Array.isArray(statement.args) ? statement.args.length : Object.keys(statement.args ?? {}).length)
  }
  const counted = new Proxy(client, {
    get(target, property) {
      if (property === "execute") {
        return async (statement: InStatement) => {
          calls++
          record(statement)
          return await target.execute(statement)
        }
      }
      if (property === "batch") {
        return async (statements: InStatement[], mode?: "write" | "read" | "deferred") => {
          calls++
          statements.forEach(record)
          return await target.batch(statements, mode)
        }
      }
      const value: unknown = Reflect.get(target, property, target)
      return typeof value === "function" ? value.bind(target) : value
    },
  })
  const db: SyncDatabase = drizzle({ client: counted })
  const clock = { now: Date.now() }
  const services: SyncLiveServices = {
    db,
    now: () => clock.now,
    identify: async (request: Request) => {
      const id = request.headers.get("x-user")
      const teams = request.headers.get("x-teams")
      return id ? { user: { id, ...(teams !== null ? { teams: teams ? teams.split(",") : [] } : {}) }, session: null } : null
    },
    ...(options.live ? { live: options.live } : {}),
    definitions: { [options.name]: options.definition, ...options.definitions },
  }
  const route = `/_vitehub/sync/${options.name}`
  const call = (request: Request, using: SyncServices = services) => handleSyncRequest(options.name, options.definition, request, using)

  function pullUrl(query: Held & { where?: SyncValues, paged?: boolean, after?: string }): URL {
    const url = new URL(route, origin)
    if (query.cursor !== undefined) url.searchParams.set("cursor", String(query.cursor))
    if (query.scope) url.searchParams.set("scope", query.scope)
    if (query.version) url.searchParams.set("version", query.version)
    if (query.where) url.searchParams.set("where", JSON.stringify(query.where))
    if (query.paged) url.searchParams.set("paged", "1")
    if (query.after) url.searchParams.set("after", query.after)
    return url
  }

  async function pull(caller: Caller | string | null, query: Held & { where?: SyncValues, paged?: boolean, after?: string } = {}, headers: Record<string, string> = {}) {
    const response = await call(new Request(pullUrl(query), { headers: { ...callerHeaders(caller), ...headers } }))
    return { status: response.status, headers: response.headers, body: await response.json() as SyncPullResponse & { code?: string, message?: string } }
  }

  async function start(caller: Caller | string | null, where?: SyncValues, headers: Record<string, string> = {}) {
    const { body } = await pull(caller, where ? { where } : {}, headers)
    return { scope: body.scope.id, cursor: body.cursor, version: body.version, account: body.account }
  }

  async function push(caller: Caller | string | null, body: Held & { where?: SyncValues, mutations: unknown[] }, headers: Record<string, string> = {}, extra: Pick<SyncServices, "push"> = {}) {
    const response = await call(new Request(new URL(route, origin), {
      method: "POST",
      headers: { "content-type": "application/json", origin, ...callerHeaders(caller), ...headers },
      body: JSON.stringify(body),
    }), extra.push ? { ...services, ...extra } : services)
    return { status: response.status, body: await response.json() as SyncPushResponse & { code?: string, message?: string } }
  }

  const liveCall = (request: Request, using: SyncLiveServices = services) => handleSyncLiveRequest(request, using)

  async function live(caller: Caller | string | null, pulls: Partial<SyncLivePull>[] = [{}], using: SyncLiveServices = services) {
    const controller = new AbortController()
    const response = await liveCall(new Request(new URL(syncLiveRoute, origin), {
      method: "POST",
      headers: { "content-type": "application/json", origin, ...callerHeaders(caller) },
      body: JSON.stringify({ pulls: pulls.map(pull => ({ name: options.name, ...pull })) }),
      signal: controller.signal,
    }), using)
    return { response, abort: () => controller.abort() }
  }

  return { client, db, clock, services, parameters, sqls, calls: () => calls, call, pull, start, push, live, liveCall }
}

export interface ParsedEvent {
  event: string
  id?: string
  data: unknown
}

export function readEvents(response: Response) {
  const reader = response.body!.getReader()
  const decoder = new TextDecoder()
  let buffer = ""
  let pending: Promise<ReadableStreamReadResult<Uint8Array>> | undefined
  const comments: string[] = []

  function parse(block: string): ParsedEvent | undefined {
    const event: ParsedEvent = { event: "message", data: undefined }
    let data: string | undefined
    for (const line of block.split("\n")) {
      if (line.startsWith(":")) comments.push(line)
      else if (line.startsWith("event: ")) event.event = line.slice(7)
      else if (line.startsWith("id: ")) event.id = line.slice(4)
      else if (line.startsWith("data: ")) data = (data === undefined ? "" : `${data}\n`) + line.slice(6)
    }
    if (data === undefined) return undefined
    event.data = JSON.parse(data)
    return event
  }

  async function next(ms: number): Promise<ParsedEvent | "timeout" | "end"> {
    const deadline = Date.now() + ms
    for (;;) {
      const split = buffer.indexOf("\n\n")
      if (split >= 0) {
        const block = buffer.slice(0, split)
        buffer = buffer.slice(split + 2)
        const event = parse(block)
        if (event) return event
        continue
      }
      const left = deadline - Date.now()
      if (left <= 0) return "timeout"
      pending ??= reader.read()
      const result = await Promise.race([pending, new Promise<"timeout">(resolve => setTimeout(() => resolve("timeout"), left))])
      if (result === "timeout") return "timeout"
      pending = undefined
      if (result.done) return "end"
      buffer += decoder.decode(result.value, { stream: true })
    }
  }

  return { next, comments, cancel: () => reader.cancel() }
}

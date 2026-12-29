import { isRecord } from "@vite-hub/internal/object"
import * as v from "valibot"

import { defineCapability } from "../capability-runtime.ts"
import { defineInternalTool, jsonObjectSchema } from "./internal.ts"

import type {
  AgentCapabilityContext,
  AgentCapabilityDefinition,
  AgentToolPolicyDecision,
  AgentToolSet,
  MaybePromise,
} from "../types.ts"
import type { WritableWorkspaceFacade } from "@vite-hub/workspace"
import type { JsonSchema } from "./internal.ts"
import { agentDiagnostics } from "../agent-diagnostics.ts"

export type MemoryKind = "episodic" | "procedural" | "profile" | "semantic" | (string & {})

export interface MemoryScope {
  agent?: string
  environment?: string
  project?: string
  session?: string
  tenant?: string
  thread?: string
  user?: string
  workspace?: string
}

export interface MemoryProvenance {
  messageIds?: string[]
  runId?: string
  source?: "assistant" | "background" | "import" | "system" | "tool" | "user" | (string & {})
  threadId?: string
  toolName?: string
}

export interface MemoryRecord {
  confidence?: number
  content: string
  createdAt: string
  digest: string
  id: string
  kind: MemoryKind
  metadata?: Record<string, unknown>
  pinned?: boolean
  provenance?: MemoryProvenance
  scope: MemoryScope
  status: "active" | "deleted" | "superseded"
  store: string
  supersedes?: string[]
  tags?: string[]
  title?: string
  updatedAt: string
  version: number
}

export interface MemorySearchRequest {
  after?: string
  before?: string
  kinds?: MemoryKind[]
  limit?: number
  query: string
  scope: MemoryScope
  store: string
  tags?: string[]
}

export interface MemorySearchResult {
  items: Array<{
    createdAt: string
    id: string
    kind: MemoryKind
    provenance?: MemoryProvenance
    score?: number
    snippet: string
    tags?: string[]
    title?: string
    updatedAt: string
  }>
}

export interface MemoryReadRequest {
  id: string
  scope: MemoryScope
  store: string
}

export interface MemoryAppendRequest {
  confidence?: number
  content: string
  kind: MemoryKind
  metadata?: Record<string, unknown>
  pinned?: boolean
  provenance?: MemoryProvenance
  scope: MemoryScope
  store: string
  supersedes?: string[]
  tags?: string[]
  title?: string
}

export interface MemoryDeleteRequest {
  id: string
  reason?: string
  scope: MemoryScope
  store: string
}

export interface MemoryExportRequest {
  scope: MemoryScope
  store: string
}

export interface MemoryStoreAdapter {
  append: (request: MemoryAppendRequest) => MaybePromise<{ action: "created" | "superseded", item: MemoryRecord }>
  delete: (request: MemoryDeleteRequest) => MaybePromise<{ deletedId: string, ok: true, tombstoneId: string }>
  export: (request: MemoryExportRequest) => MaybePromise<{ items: MemoryRecord[] }>
  read: (request: MemoryReadRequest) => MaybePromise<{ item: MemoryRecord | null }>
  search: (request: MemorySearchRequest) => MaybePromise<MemorySearchResult>
}

export interface MemoryStoreFactory {
  create: (context: AgentCapabilityContext) => MaybePromise<MemoryStoreAdapter>
  kind: string
}

export interface MemoryStoreOptions {
  adapter: MemoryStoreAdapter | MemoryStoreFactory
  allowKinds?: MemoryKind[]
  read?: {
    tools?: {
      read?: boolean
      search?: boolean
    }
  }
  scope: MemoryScope | ((context: AgentCapabilityContext) => MemoryScope)
  write?: {
    mode?: "off" | "tool"
    policy?: AgentToolPolicyDecision
  }
}

export interface MemoryCapabilityOptions {
  stores: Record<string, MemoryStoreOptions>
}

export interface WorkspaceJsonlMemoryStoreOptions {
  path?: string
}

type MemoryEvent = MemoryUpsertEvent | MemorySupersedeEvent | MemoryDeleteEvent

const memoryScopeSchema = v.object({
  agent: v.optional(v.string()),
  environment: v.optional(v.string()),
  project: v.optional(v.string()),
  session: v.optional(v.string()),
  tenant: v.optional(v.string()),
  thread: v.optional(v.string()),
  user: v.optional(v.string()),
  workspace: v.optional(v.string()),
})

const memoryEventEntries = {
  digest: v.string(),
  id: v.string(),
  scope: memoryScopeSchema,
  store: v.string(),
  version: v.number(),
}

const memoryEventSchema = v.variant("op", [
  v.object({
    ...memoryEventEntries,
    op: v.literal("upsert"),
    confidence: v.optional(v.number()),
    content: v.string(),
    createdAt: v.string(),
    kind: v.string(),
    metadata: v.optional(v.record(v.string(), v.unknown())),
    pinned: v.optional(v.boolean()),
    provenance: v.optional(v.object({
      messageIds: v.optional(v.array(v.string())),
      runId: v.optional(v.string()),
      source: v.optional(v.string()),
      threadId: v.optional(v.string()),
      toolName: v.optional(v.string()),
    })),
    status: v.picklist(["active", "superseded"]),
    supersedes: v.optional(v.array(v.string())),
    tags: v.optional(v.array(v.string())),
    title: v.optional(v.string()),
    updatedAt: v.string(),
  }),
  v.object({ ...memoryEventEntries, op: v.literal("supersede"), supersededAt: v.string(), supersededBy: v.string() }),
  v.object({ ...memoryEventEntries, op: v.literal("delete"), deletedAt: v.string(), reason: v.optional(v.string()), tombstoneId: v.string() }),
])

interface MemoryUpsertEvent extends Omit<MemoryRecord, "status"> {
  op: "upsert"
  status: "active" | "superseded"
}

interface MemorySupersedeEvent {
  digest: string
  id: string
  op: "supersede"
  scope: MemoryScope
  store: string
  supersededAt: string
  supersededBy: string
  version: number
}

interface MemoryDeleteEvent {
  deletedAt: string
  digest: string
  id: string
  op: "delete"
  reason?: string
  scope: MemoryScope
  store: string
  tombstoneId: string
  version: number
}

const storePropertySchema: JsonSchema = {
  description: "Memory store name. Omit only when the capability has one store or an `agent` store.",
  type: "string",
}

const stringArraySchema: JsonSchema = {
  items: { type: "string" },
  type: "array",
}

const memorySearchInputSchema = jsonObjectSchema({
  after: { description: "Include records updated at or after this ISO timestamp.", type: "string" },
  before: { description: "Include records updated at or before this ISO timestamp.", type: "string" },
  kinds: stringArraySchema,
  limit: { minimum: 1, type: "number" },
  query: { type: "string" },
  store: storePropertySchema,
  tags: stringArraySchema,
}, ["query"])

const memoryReadInputSchema = jsonObjectSchema({
  id: { type: "string" },
  store: storePropertySchema,
}, ["id"])

const memoryRememberInputSchema = jsonObjectSchema({
  confidence: { maximum: 1, minimum: 0, type: "number" },
  content: { type: "string" },
  kind: { type: "string" },
  metadata: { additionalProperties: true, type: "object" },
  pinned: { type: "boolean" },
  provenance: { additionalProperties: true, type: "object" },
  store: storePropertySchema,
  supersedes: stringArraySchema,
  tags: stringArraySchema,
  title: { type: "string" },
}, ["content", "kind"])

const memoryDeleteInputSchema = jsonObjectSchema({
  id: { type: "string" },
  reason: { type: "string" },
  store: storePropertySchema,
}, ["id"])

function createMemoryId(prefix = "mem") {
  return `${prefix}_${globalThis.crypto?.randomUUID?.().replace(/-/g, "") || Math.random().toString(36).slice(2)}`
}

async function digestMemoryValue(value: unknown): Promise<string> {
  const input = JSON.stringify(value)
  if (globalThis.crypto?.subtle) {
    const bytes = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(input))
    return `sha256:${Array.from(new Uint8Array(bytes)).map(byte => byte.toString(16).padStart(2, "0")).join("")}`
  }
  let hash = 5381
  for (let index = 0; index < input.length; index++) hash = ((hash << 5) + hash) ^ input.charCodeAt(index)
  return `djb2:${(hash >>> 0).toString(16)}`
}

function normalizeMemoryScope(scope: MemoryScope | undefined): MemoryScope {
  const normalized: MemoryScope = {}
  for (const [key, value] of Object.entries(scope || {}) as Array<[keyof MemoryScope, string | undefined]>) {
    if (value) normalized[key] = value
  }
  return normalized
}

function memoryScopeMatches(record: MemoryRecord | MemorySupersedeEvent | MemoryDeleteEvent, scope: MemoryScope) {
  return Object.entries(scope).every(([key, value]) => (record.scope as Record<string, unknown>)[key] === value)
}

function createMemorySnippet(record: MemoryRecord, query: string) {
  const text = [record.title, record.content].filter(Boolean).join("\n")
  const normalized = text.toLowerCase()
  const needle = query.toLowerCase()
  const index = needle ? normalized.indexOf(needle) : -1
  if (index < 0) return text.slice(0, 300)
  return text.slice(Math.max(0, index - 80), index + Math.max(needle.length, 1) + 220)
}

function scoreMemoryRecord(record: MemoryRecord, needle: string) {
  if (!needle) return 1
  const haystack = record.title || record.tags?.length
    ? [record.title, record.content, ...(record.tags || [])].filter(Boolean).join("\n").toLowerCase()
    : record.content.toLowerCase()
  let score = 0
  let index = haystack.indexOf(needle)
  while (index >= 0) {
    score++
    index = haystack.indexOf(needle, index + needle.length)
  }
  return score
}

function getWritableWorkspace(context: AgentCapabilityContext): WritableWorkspaceFacade | undefined {
  const workspace = context.workspace as WritableWorkspaceFacade | undefined
  return workspace?.fs && "appendFile" in workspace.fs && "writeFile" in workspace.fs ? workspace : undefined
}

async function appendWorkspaceJsonl(path: string, context: AgentCapabilityContext, lines: readonly string[]) {
  const workspace = getWritableWorkspace(context)
  if (!workspace) throw agentDiagnostics.AGENT_R0118({ message: "[vitehub:agent] workspaceJsonlMemoryStore() requires an agent workspace with write access." })
  const parent = path.split("/").slice(0, -1).join("/")
  if (parent) {
    await workspace.fs.mkdir(parent, { recursive: true })
  }
  await workspace.fs.appendFile(path, `${lines.join("\n")}\n`)
}

const textEncoder = new TextEncoder()

function isStringArray(value: unknown): value is string[] {
  if (!Array.isArray(value)) return false
  for (let index = 0; index < value.length; index++) {
    if (typeof value[index] !== "string") return false
  }
  return true
}

function parseMemoryScope(value: unknown): MemoryScope | undefined {
  if (!isRecord(value)) return undefined
  const scope: MemoryScope = {}
  for (const key of ["agent", "environment", "project", "session", "tenant", "thread", "user", "workspace"] as const) {
    const field = value[key]
    if (field === undefined) continue
    if (typeof field !== "string") return undefined
    scope[key] = field
  }
  return scope
}

function parseMemoryProvenance(value: unknown): MemoryProvenance | undefined {
  if (!isRecord(value)) return undefined
  const provenance: MemoryProvenance = {}
  if (value.messageIds !== undefined) {
    if (!isStringArray(value.messageIds)) return undefined
    provenance.messageIds = value.messageIds
  }
  for (const key of ["runId", "source", "threadId", "toolName"] as const) {
    const field = value[key]
    if (field === undefined) continue
    if (typeof field !== "string") return undefined
    provenance[key] = field
  }
  return provenance
}

function parseMemoryEvent(value: unknown): MemoryEvent | undefined {
  if (!isRecord(value)) return undefined
  const op = value.op
  if (op !== "upsert" && op !== "supersede" && op !== "delete") return undefined
  if (
    typeof value.digest !== "string"
    || typeof value.id !== "string"
    || typeof value.store !== "string"
    || typeof value.version !== "number"
    || Number.isNaN(value.version)
  ) {
    return undefined
  }
  const scope = parseMemoryScope(value.scope)
  if (!scope) return undefined
  if (op === "supersede") {
    if (typeof value.supersededAt !== "string" || typeof value.supersededBy !== "string") return undefined
    return {
      digest: value.digest,
      id: value.id,
      op,
      scope,
      store: value.store,
      supersededAt: value.supersededAt,
      supersededBy: value.supersededBy,
      version: value.version,
    }
  }
  if (op === "delete") {
    if (typeof value.deletedAt !== "string" || typeof value.tombstoneId !== "string") return undefined
    if (value.reason !== undefined && typeof value.reason !== "string") return undefined
    return {
      deletedAt: value.deletedAt,
      digest: value.digest,
      id: value.id,
      op,
      ...(value.reason !== undefined ? { reason: value.reason } : {}),
      scope,
      store: value.store,
      tombstoneId: value.tombstoneId,
      version: value.version,
    }
  }
  if (
    typeof value.content !== "string"
    || typeof value.createdAt !== "string"
    || typeof value.kind !== "string"
    || typeof value.updatedAt !== "string"
    || (value.status !== "active" && value.status !== "superseded")
  ) {
    return undefined
  }
  if (value.confidence !== undefined && (typeof value.confidence !== "number" || Number.isNaN(value.confidence))) return undefined
  if (value.pinned !== undefined && typeof value.pinned !== "boolean") return undefined
  if (value.title !== undefined && typeof value.title !== "string") return undefined
  if (value.supersedes !== undefined && !isStringArray(value.supersedes)) return undefined
  if (value.tags !== undefined && !isStringArray(value.tags)) return undefined
  if (value.metadata !== undefined && !isRecord(value.metadata)) return undefined
  const provenance = value.provenance === undefined ? undefined : parseMemoryProvenance(value.provenance)
  if (value.provenance !== undefined && !provenance) return undefined
  return {
    ...(value.confidence !== undefined ? { confidence: value.confidence } : {}),
    content: value.content,
    createdAt: value.createdAt,
    digest: value.digest,
    id: value.id,
    kind: value.kind,
    ...(value.metadata !== undefined ? { metadata: value.metadata } : {}),
    op,
    ...(value.pinned !== undefined ? { pinned: value.pinned } : {}),
    ...(provenance !== undefined ? { provenance } : {}),
    scope,
    status: value.status,
    store: value.store,
    ...(value.supersedes !== undefined ? { supersedes: value.supersedes } : {}),
    ...(value.tags !== undefined ? { tags: value.tags } : {}),
    ...(value.title !== undefined ? { title: value.title } : {}),
    updatedAt: value.updatedAt,
    version: value.version,
  }
}

type MemoryFileStat =
  | { kind: "missing" }
  | { kind: "unsupported" }
  | { fingerprint: string, kind: "ok", size: number }

async function statMemoryFile(path: string, context: AgentCapabilityContext): Promise<MemoryFileStat> {
  const workspace = context.workspace
  if (!workspace) throw agentDiagnostics.AGENT_R0119({ message: "[vitehub:agent] workspaceJsonlMemoryStore() requires an agent workspace." })
  if (typeof workspace.fs.stat !== "function") return { kind: "unsupported" }
  let raw: unknown
  try {
    raw = await workspace.fs.stat(path)
  }
  catch (error) {
    const code = Reflect.get(Object(error), "code")
    if (code === "WORKSPACE_NOT_FOUND" || code === "ENOENT") return { kind: "missing" }
    return { kind: "unsupported" }
  }
  if (!isRecord(raw) || typeof raw.size !== "number" || !Number.isFinite(raw.size)) return { kind: "unsupported" }
  const mtimeMs = typeof raw.mtimeMs === "number" && Number.isFinite(raw.mtimeMs)
    ? raw.mtimeMs
    : raw.mtime instanceof Date
      ? raw.mtime.getTime()
      : typeof raw.mtime === "number" && Number.isFinite(raw.mtime)
        ? raw.mtime
        : undefined
  const revision = typeof raw.revision === "string" ? raw.revision : undefined
  const digest = typeof raw.digest === "string" ? raw.digest : undefined
  if (mtimeMs === undefined && revision === undefined && digest === undefined) return { kind: "unsupported" }
  return {
    fingerprint: `${raw.size}|${mtimeMs ?? ""}|${revision ?? ""}|${digest ?? ""}`,
    kind: "ok",
    size: raw.size,
  }
}

async function readWorkspaceJsonl(path: string, context: AgentCapabilityContext): Promise<MemoryEvent[]> {
  const workspace = context.workspace
  if (!workspace) throw agentDiagnostics.AGENT_R0119({ message: "[vitehub:agent] workspaceJsonlMemoryStore() requires an agent workspace." })
  let contents = ""
  try {
    contents = await workspace.fs.readFile(path, { encoding: "utf8" })
  }
  catch (error) {
    const code = Reflect.get(Object(error), "code")
    if (code === "WORKSPACE_NOT_FOUND" || code === "ENOENT") return []
    throw error
  }
  const events: MemoryEvent[] = []
  for (const [index, line] of contents.split(/\r?\n/).entries()) {
    if (!line.trim()) continue
    let value: unknown
    try {
      value = JSON.parse(line)
    }
    catch {
      continue
    }
    const parsed = parseMemoryEvent(value)
    if (!parsed) {
      const result = v.safeParse(memoryEventSchema, value)
      const issues = result.success ? "Invalid memory event." : v.summarize(result.issues)
      throw agentDiagnostics.AGENT_MEMORY_EVENT_INVALID({ issues, line: index + 1, path })
    }
    events.push(parsed)
  }
  return events
}

function memoryScopeCacheKey(store: string, scope: MemoryScope): string {
  const entries = Object.entries(scope).sort(([left], [right]) => left.localeCompare(right))
  return `${store}\0${JSON.stringify(entries)}`
}

function applyMemoryEventToActiveMap(
  records: Map<string, MemoryRecord>,
  event: MemoryEvent,
  scope: MemoryScope,
  store: string,
): void {
  if (event.store !== store || !memoryScopeMatches(event, scope)) return
  if (event.op === "delete" || event.op === "supersede") {
    records.delete(event.id)
    return
  }
  if (event.status === "active") {
    const { op: _op, ...record } = event
    records.set(event.id, record)
    return
  }
  records.delete(event.id)
}

function reduceMemoryEventsToMap(events: readonly MemoryEvent[], scope: MemoryScope, store: string): Map<string, MemoryRecord> {
  const records = new Map<string, MemoryRecord>()
  for (const event of events) applyMemoryEventToActiveMap(records, event, scope, store)
  return records
}

interface MemoryMatch {
  record: MemoryRecord
  score: number
}

function compareMemoryMatches(left: MemoryMatch, right: MemoryMatch) {
  return right.score - left.score || right.record.updatedAt.localeCompare(left.record.updatedAt)
}

function searchMemoryRecords(records: Iterable<MemoryRecord>, request: MemorySearchRequest) {
  const needle = request.query.toLowerCase()
  const limit = Math.trunc(request.limit || 10)
  const matches: MemoryMatch[] = []
  const keepSorted = limit > 0 && limit <= 64
  const kinds = request.kinds ? new Set(request.kinds) : undefined
  const tags = request.tags ? new Set(request.tags) : undefined
  const after = request.after ? Date.parse(request.after) : undefined
  const before = request.before ? Date.parse(request.before) : undefined
  for (const record of records) {
    if (kinds && !kinds.has(record.kind)) continue
    if (tags && !record.tags?.some(tag => tags.has(tag))) continue
    if (after !== undefined && !(Date.parse(record.updatedAt) >= after)) continue
    if (before !== undefined && !(Date.parse(record.updatedAt) <= before)) continue
    const score = scoreMemoryRecord(record, needle)
    if (!score) continue
    const match = { record, score }
    if (!keepSorted) {
      matches.push(match)
      continue
    }
    const last = matches[limit - 1]
    if (last && compareMemoryMatches(match, last) >= 0) continue
    const index = matches.findIndex(current => compareMemoryMatches(match, current) < 0)
    if (index < 0) matches.push(match)
    else matches.splice(index, 0, match)
    if (matches.length > limit) matches.pop()
  }
  return keepSorted ? matches : matches.sort(compareMemoryMatches).slice(0, limit)
}

export function workspaceJsonlMemoryStore(options: WorkspaceJsonlMemoryStoreOptions = {}): MemoryStoreFactory {
  const path = options.path || "memory/memory.jsonl"
  return {
    kind: "workspace-jsonl",
    create(context) {
      let cached: {
        events: MemoryEvent[]
        fingerprint: string
        reducedByScope: Map<string, { map: Map<string, MemoryRecord>, scope: MemoryScope, store: string }>
        size: number
      } | undefined
      let pendingWrites = 0
      let writeEpoch = 0

      const getReducedMap = async (scope: MemoryScope, store: string): Promise<Map<string, MemoryRecord>> => {
        const stat = await statMemoryFile(path, context)
        if (stat.kind === "missing") {
          cached = undefined
          return new Map()
        }
        if (stat.kind === "unsupported") {
          cached = undefined
          return reduceMemoryEventsToMap(await readWorkspaceJsonl(path, context), scope, store)
        }
        if (!cached || cached.fingerprint !== stat.fingerprint || cached.size !== stat.size) {
          const readEpoch = writeEpoch
          const events = await readWorkspaceJsonl(path, context)
          if (pendingWrites > 0 || writeEpoch !== readEpoch) {
            return reduceMemoryEventsToMap(events, scope, store)
          }
          cached = {
            events,
            fingerprint: stat.fingerprint,
            reducedByScope: new Map(),
            size: stat.size,
          }
        }
        const scopeKey = memoryScopeCacheKey(store, scope)
        let entry = cached.reducedByScope.get(scopeKey)
        if (!entry) {
          entry = {
            map: reduceMemoryEventsToMap(cached.events, scope, store),
            scope: { ...scope },
            store,
          }
          cached.reducedByScope.set(scopeKey, entry)
        }
        return entry.map
      }

      const appendWithCache = async (newEvents: readonly MemoryEvent[], lines: readonly string[]) => {
        const payload = `${lines.join("\n")}\n`
        const appendedBytes = textEncoder.encode(payload).byteLength
        const startEpoch = writeEpoch
        const hadCache = cached !== undefined && pendingWrites === 0
        const expectedSize = hadCache ? cached!.size + appendedBytes : -1
        pendingWrites += 1
        try {
          await appendWorkspaceJsonl(path, context, lines)
        }
        finally {
          pendingWrites -= 1
          writeEpoch += 1
        }
        if (!hadCache || pendingWrites > 0 || writeEpoch !== startEpoch + 1) {
          cached = undefined
          return
        }
        const nextStat = await statMemoryFile(path, context)
        if (nextStat.kind === "ok" && nextStat.size === expectedSize && cached) {
          for (const event of newEvents) {
            cached.events.push(event)
            for (const entry of cached.reducedByScope.values()) {
              applyMemoryEventToActiveMap(entry.map, event, entry.scope, entry.store)
            }
          }
          cached.size = nextStat.size
          cached.fingerprint = nextStat.fingerprint
        }
        else {
          cached = undefined
        }
      }

      return {
        async append(request) {
          const now = new Date().toISOString()
          const base = {
            confidence: request.confidence,
            content: request.content,
            createdAt: now,
            id: createMemoryId(),
            kind: request.kind,
            metadata: request.metadata,
            pinned: request.pinned,
            provenance: request.provenance,
            scope: request.scope,
            store: request.store,
            supersedes: request.supersedes,
            tags: request.tags,
            title: request.title,
            updatedAt: now,
            version: 1,
          }
          const event: MemoryUpsertEvent = {
            ...base,
            digest: await digestMemoryValue(base),
            op: "upsert",
            status: "active",
          }
          const supersedeEvents: MemorySupersedeEvent[] = await Promise.all((request.supersedes || []).map(async id => ({
            digest: await digestMemoryValue({ id, supersededAt: now, supersededBy: event.id }),
            id,
            op: "supersede" as const,
            scope: request.scope,
            store: request.store,
            supersededAt: now,
            supersededBy: event.id,
            version: 1,
          })))
          const allEvents: MemoryEvent[] = [event, ...supersedeEvents]
          await appendWithCache(allEvents, allEvents.map(item => JSON.stringify(item)))
          return { action: request.supersedes?.length ? "superseded" : "created", item: { ...event, status: "active" } }
        },
        async delete(request) {
          const event: MemoryDeleteEvent = {
            deletedAt: new Date().toISOString(),
            digest: await digestMemoryValue(request),
            id: request.id,
            op: "delete",
            reason: request.reason,
            scope: request.scope,
            store: request.store,
            tombstoneId: createMemoryId("mem_del"),
            version: 1,
          }
          await appendWithCache([event], [JSON.stringify(event)])
          return { deletedId: request.id, ok: true, tombstoneId: event.tombstoneId }
        },
        async export(request) {
          return { items: [...(await getReducedMap(request.scope, request.store)).values()] }
        },
        async read(request) {
          return { item: (await getReducedMap(request.scope, request.store)).get(request.id) || null }
        },
        async search(request) {
          const records = await getReducedMap(request.scope, request.store)
          const matches = searchMemoryRecords(records.values(), request)
          return {
            items: matches.map(({ record, score }) => ({
              createdAt: record.createdAt,
              id: record.id,
              kind: record.kind,
              provenance: record.provenance,
              score,
              snippet: createMemorySnippet(record, request.query),
              tags: record.tags,
              title: record.title,
              updatedAt: record.updatedAt,
            })),
          }
        },
      }
    },
  }
}

function resolveMemoryStore(adapter: MemoryStoreAdapter | MemoryStoreFactory, context: AgentCapabilityContext): MaybePromise<MemoryStoreAdapter> {
  return "create" in adapter ? adapter.create(context) : adapter
}

function resolveMemoryScope(options: MemoryStoreOptions, context: AgentCapabilityContext): MemoryScope {
  const scope = typeof options.scope === "function" ? options.scope(context) : options.scope
  if (!scope || !Object.values(scope).some(Boolean)) {
    throw agentDiagnostics.AGENT_R0120({ message: "[vitehub:agent] memory() stores require an explicit scope." })
  }
  return normalizeMemoryScope(scope)
}

function assertMemoryKind(options: MemoryStoreOptions, kind: MemoryKind) {
  if (options.allowKinds?.length && !options.allowKinds.includes(kind)) {
    throw agentDiagnostics.AGENT_R0121({ message: `[vitehub:agent] Memory kind "${kind}" is not allowed for this store.` })
  }
}

export function memory(options: MemoryCapabilityOptions): AgentCapabilityDefinition {
  for (const [storeName, storeOptions] of Object.entries(options.stores)) {
    if (Object.hasOwn(storeOptions, "retention")) {
      throw agentDiagnostics.AGENT_R0120({ message: `[vitehub:agent] Memory store "${storeName}" sets retention, but memory() has no retention. memory_delete appends a tombstone and keeps the record. Remove retention, and delete records in the store yourself when you must erase them.` })
    }
  }
  return defineCapability({
    id: "memory",
    async resolve(context) {
      const resolved = new Map<string, { adapter: MemoryStoreAdapter, options: MemoryStoreOptions, scope: MemoryScope }>()
      for (const [storeName, storeOptions] of Object.entries(options.stores)) {
        resolved.set(storeName, {
          adapter: await resolveMemoryStore(storeOptions.adapter, context),
          options: storeOptions,
          scope: resolveMemoryScope(storeOptions, context),
        })
      }
      const defaultStoreName = resolved.has("agent")
        ? "agent"
        : resolved.size === 1
          ? [...resolved.keys()][0]
          : undefined
      const getStore = (name?: string) => {
        const storeName = name || defaultStoreName
        if (!storeName) throw agentDiagnostics.AGENT_R0122({ message: "[vitehub:agent] Multiple memory stores are configured; pass `store` explicitly." })
        const store = resolved.get(storeName)
        if (!store) throw agentDiagnostics.AGENT_R0123({ message: `[vitehub:agent] Unknown memory store "${storeName}".` })
        return { storeName, ...store }
      }
      const readSearchAllowed = (options: MemoryStoreOptions) => options.read?.tools?.search !== false
      const readOneAllowed = (options: MemoryStoreOptions) => options.read?.tools?.read !== false
      const assertReadAllowed = (selected: ReturnType<typeof getStore>, tool: "read" | "search") => {
        const allowed = tool === "search" ? readSearchAllowed(selected.options) : readOneAllowed(selected.options)
        if (!allowed) throw agentDiagnostics.AGENT_R0124({ message: `[vitehub:agent] Memory store "${selected.storeName}" does not allow ${tool}.` })
      }
      const assertWriteAllowed = (selected: ReturnType<typeof getStore>) => {
        if (selected.options.write?.mode !== "tool") {
          throw agentDiagnostics.AGENT_R0125({ message: `[vitehub:agent] Memory store "${selected.storeName}" does not allow writes.` })
        }
      }
      const writePolicy = ({ input }: { input?: unknown }) => {
        const selected = getStore((input as { store?: string } | undefined)?.store)
        assertWriteAllowed(selected)
        return selected.options.write?.policy || "allow"
      }
      const hasWritePolicy = [...resolved.values()].some(store => store.options.write?.policy !== undefined)
      const tools: AgentToolSet = {}
      if ([...resolved.values()].some(store => readSearchAllowed(store.options))) {
        tools.memory_search = defineInternalTool({
          description: "Search durable scoped memory records.",
          execute: ({ after, before, kinds, limit, query, store, tags }: MemorySearchRequest & { store?: string }) => {
            const selected = getStore(store)
            assertReadAllowed(selected, "search")
            return selected.adapter.search({ after, before, kinds, limit, query, scope: selected.scope, store: selected.storeName, tags })
          },
          inputSchema: memorySearchInputSchema,
          name: "memory_search",
          replay: "safe",
        })
      }
      if ([...resolved.values()].some(store => readOneAllowed(store.options))) {
        tools.memory_read = defineInternalTool({
          description: "Read one durable memory record by id.",
          execute: ({ id, store }: { id: string, store?: string }) => {
            const selected = getStore(store)
            assertReadAllowed(selected, "read")
            return selected.adapter.read({ id, scope: selected.scope, store: selected.storeName })
          },
          inputSchema: memoryReadInputSchema,
          name: "memory_read",
          replay: "safe",
        })
      }
      if ([...resolved.values()].some(store => store.options.write?.mode === "tool")) {
        tools.memory_remember = defineInternalTool({
          description: "Create a durable scoped memory record. Use only for information that should persist across future agent invocations.",
          execute: ({ confidence, content, kind, metadata, pinned, provenance, store, supersedes, tags, title }: MemoryAppendRequest & { store?: string }) => {
            const selected = getStore(store)
            assertWriteAllowed(selected)
            assertMemoryKind(selected.options, kind)
            return selected.adapter.append({
              confidence,
              content,
              kind,
              metadata,
              pinned,
              provenance: {
                runId: context.run?.runId,
                source: "tool",
                threadId: context.run?.threadId,
                toolName: "memory_remember",
                ...provenance,
              },
              scope: selected.scope,
              store: selected.storeName,
              supersedes,
              tags,
              title,
            })
          },
          inputSchema: memoryRememberInputSchema,
          name: "memory_remember",
          policy: hasWritePolicy ? writePolicy : undefined,
        })
        tools.memory_delete = defineInternalTool({
          description: "Soft-delete one durable memory record.",
          execute: ({ id, reason, store }: { id: string, reason?: string, store?: string }) => {
            const selected = getStore(store)
            assertWriteAllowed(selected)
            return selected.adapter.delete({ id, reason, scope: selected.scope, store: selected.storeName })
          },
          inputSchema: memoryDeleteInputSchema,
          name: "memory_delete",
          policy: hasWritePolicy ? writePolicy : undefined,
        })
      }
      context.tools.add(tools)
    },
  })
}

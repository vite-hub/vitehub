/*
 * An Airtable table as a tracker, over the plain REST API.
 *
 * - The caller names the columns. `fields.key` and `fields.title` are required, and a ticket has no state, assignee,
 *   priority, labels or pull request without its column. A ref whose key looks like a record id (`rec` and 14
 *   characters) is read by id, any other key is looked up in the key column with `filterByFormula`.
 * - The ordered states are the choices of the state column, read from the schema endpoint (scope `schema.bases:read`).
 *   When the token cannot read it, `states` of the options are used, and with neither, `setState()` rejects with
 *   `NotFoundError`. The id of a state is its name, which is what Airtable takes when it writes a single select.
 * - Airtable keeps no history. `events()` has the time that the record was created, and the time of the last change
 *   when `fields.updatedAt` names a last-modified column.
 * - The checklist is the task list of the description column, read and written as the GitHub adapter does.
 * - A 401 rejects with `TokenRevokedError`, a 403 with `InsufficientScopeError` and a 429 with `RateLimitedError`.
 *   No error carries the token.
 */
import { ForgeApiError, InsufficientScopeError, NotFoundError, RateLimitedError, TokenRevokedError, UnsupportedOperationError } from "forges"
import type { Label, ThreadRef } from "forges"

import { mapTasks } from "./checklist.ts"
import type { Ticket, TicketChecklistItem, TicketEvent, TicketOptions, TicketPerson, TicketPriority, TicketProvider, TicketRef, TicketState, TicketStateType } from "./model.ts"

const source = "airtable"
const name = "Airtable"
const api = "https://api.airtable.com/v0"
const recordId = /^rec[A-Za-z0-9]{14}$/

/** The columns of the table, by name. Only `key` and `title` are required. */
export interface AirtableFields {
  /** The column that a person reads as the key of a ticket, such as an auto number or `NOR-142`. */
  key: string
  title: string
  /** Markdown or long text. Its task list is the checklist. */
  description?: string
  /** A single select. */
  state?: string
  /** A collaborator, multiple collaborators or text. */
  assignee?: string
  /** A single select or text, such as `Urgent`, `High`, `Medium` or `Low`. */
  priority?: string
  /** Multiple selects, or text split by commas. */
  labels?: string
  /** A URL, or text, that holds the URL of the pull request. */
  pullRequest?: string
  /** A last-modified time column. */
  updatedAt?: string
}

export interface AirtableTicketsOptions {
  /** A personal access token with `data.records:read`, and `data.records:write` to write. `schema.bases:read` reads the states. */
  token: string
  baseId: string
  /** The id or the name of the table. */
  table: string
  fields: AirtableFields
  /** The ordered states, when the token cannot read the schema. A string has the type that its name suggests. */
  states?: (string | { name: string, type?: TicketStateType })[]
  /** The URL of a pull request as the pull request column holds it. The default is the github.com URL. */
  pullRequestUrl?: (pull: ThreadRef) => string
  fetch?: typeof fetch
}

interface AirtableRecord {
  id: string
  createdTime?: string
  fields: Record<string, unknown>
}

/** An Airtable table as a tracker: a record is a ticket, and a single select column is its state. */
export function airtableTickets(options: AirtableTicketsOptions): TicketProvider {
  const { token, baseId, table, fields: columns } = options
  const send = options.fetch ?? fetch
  let schema: Promise<TicketState[]> | undefined

  async function request(method: string, path: string, init: { query?: URLSearchParams, body?: unknown, signal?: AbortSignal } = {}): Promise<unknown> {
    const query = init.query?.size ? `?${init.query}` : ""
    const url = `${api}${path}${query}`
    const response = await send(url, {
      method,
      headers: { "authorization": `Bearer ${token}`, "content-type": "application/json" },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: init.signal,
    })
    if (response.ok) return response.json()
    const text = (await response.text()).slice(0, 500)
    const context = { url: `${api}${path}`, method }
    const message = `Airtable answered ${response.status} to ${method} ${path}.`
    if (response.status === 401) throw new TokenRevokedError(`${message} The token is not valid.`, 401, text, context)
    if (response.status === 403) throw new InsufficientScopeError(`${message} The token lacks the scope or the access to the base.`, 403, text, context)
    if (response.status === 404) throw new NotFoundError(message, 404, text, context)
    if (response.status === 429) {
      const wait = Number(response.headers.get("retry-after"))
      throw new RateLimitedError(`${message} Send again later.`, 429, text, { ...context, resetAt: wait > 0 ? new Date(Date.now() + wait * 1000) : undefined })
    }
    throw new ForgeApiError(message, response.status, text, context)
  }

  const tablePath = `/${encodeURIComponent(baseId)}/${encodeURIComponent(table)}`

  async function list(formula: string, signal: AbortSignal | undefined, max?: number): Promise<AirtableRecord[]> {
    const records: AirtableRecord[] = []
    let offset: string | undefined
    do {
      const query = new URLSearchParams({ filterByFormula: formula })
      if (max) query.set("maxRecords", String(max))
      if (offset) query.set("offset", offset)
      // SAFETY: Airtable's list records endpoint answers 200 with this shape; request() threw on any other status.
      const page = await request("GET", tablePath, { query, signal }) as { records: AirtableRecord[], offset?: string }
      records.push(...page.records)
      offset = max ? undefined : page.offset
    } while (offset)
    return records
  }

  async function find(ref: TicketRef, signal: AbortSignal | undefined): Promise<AirtableRecord | undefined> {
    if (ref.source !== source) return undefined
    if (recordId.test(ref.key)) {
      try {
        // SAFETY: Airtable's get record endpoint answers 200 with one record; request() threw on any other status.
        return await request("GET", `${tablePath}/${ref.key}`, { signal }) as AirtableRecord
      }
      catch (error) {
        if (error instanceof NotFoundError) return undefined
        throw error
      }
    }
    return (await list(`(${column(columns.key)}&"")=${formulaString(ref.key)}`, signal, 1))[0]
  }

  function states(signal: AbortSignal | undefined): Promise<TicketState[]> {
    schema ??= readStates(signal).catch((error) => {
      if (!(error instanceof InsufficientScopeError || error instanceof NotFoundError)) {
        schema = undefined
        throw error
      }
      return (options.states ?? []).map(toState)
    })
    return schema
  }

  async function readStates(signal: AbortSignal | undefined): Promise<TicketState[]> {
    if (!columns.state) return []
    // SAFETY: Airtable's base schema endpoint answers 200 with its tables; request() threw on any other status.
    const meta = await request("GET", `/meta/bases/${encodeURIComponent(baseId)}/tables`, { signal }) as { tables: { id: string, name: string, fields: { id: string, name: string, options?: { choices?: { name: string }[] } }[] }[] }
    const field = meta.tables.find(candidate => candidate.id === table || candidate.name === table)?.fields.find(candidate => candidate.name === columns.state || candidate.id === columns.state)
    const choices = field?.options?.choices
    if (!choices) throw new NotFoundError(`The table ${table} has no single select column ${columns.state}.`, 404, "")
    return choices.map(choice => toState(choice.name))
  }

  async function ticketOf(record: AirtableRecord, signal: AbortSignal | undefined): Promise<Ticket> {
    const all = await states(signal)
    const current = text(field(record, columns.state))
    const description = text(field(record, columns.description))
    const checklist: TicketChecklistItem[] = []
    mapTasks(description ?? "", (task) => {
      checklist.push(task)
      return task.done
    })
    const url = text(field(record, columns.pullRequest))
    const priority = text(field(record, columns.priority))
    return {
      ref: refOf(record),
      sourceName: name,
      url: table.startsWith("tbl") ? `https://airtable.com/${baseId}/${table}/${record.id}` : undefined,
      title: text(field(record, columns.title)) ?? "",
      description,
      state: (current && (all.find(state => state.id === current) ?? toState(current))) || { id: "", name: "No state", type: "backlog" },
      states: all,
      assignees: people(field(record, columns.assignee)),
      priority: priority ? toPriority(priority) : undefined,
      labels: labelsOf(field(record, columns.labels)),
      checklist,
      pullRequests: url ? [{ title: url, state: "unknown", url }] : [],
      createdAt: date(record.createdTime),
      updatedAt: date(field(record, columns.updatedAt)),
    }
  }

  function refOf(record: AirtableRecord): TicketRef {
    return { source, key: text(field(record, columns.key)) ?? record.id }
  }

  async function required(ref: TicketRef, signal: AbortSignal | undefined): Promise<AirtableRecord> {
    const record = await find(ref, signal)
    if (!record) throw new NotFoundError(`${ref.source} ${ref.key} is not a record of the Airtable table ${table}.`, 404, "")
    return record
  }

  async function write(record: AirtableRecord, values: Record<string, unknown>, signal: AbortSignal | undefined): Promise<void> {
    await request("PATCH", `${tablePath}/${record.id}`, { body: { fields: values }, signal })
  }

  const provider: TicketProvider = {
    source,
    name,
    capabilities: { events: true, setState: Boolean(columns.state), setChecklistItem: Boolean(columns.description) },
    async get(ref, { signal }: TicketOptions = {}) {
      const record = await find(ref, signal)
      return record && ticketOf(record, signal)
    },
    async events(ref, { signal }: TicketOptions = {}) {
      const record = await required(ref, signal)
      const ticket = refOf(record)
      const events: TicketEvent[] = []
      const created = date(record.createdTime)
      const changed = date(field(record, columns.updatedAt))
      if (created) events.push({ id: `${ticket.key}-created`, ticket, kind: "opened", at: created, summary: "created" })
      if (changed && changed.getTime() !== created?.getTime()) events.push({ id: `${ticket.key}-modified`, ticket, kind: "other", at: changed, summary: "last modified" })
      return events.sort((a, b) => a.at.getTime() - b.at.getTime())
    },
    async forPullRequest(pull, { signal }: TicketOptions = {}) {
      if (!columns.pullRequest) return []
      const url = (options.pullRequestUrl ?? githubUrl)(pull)
      return (await list(`(${column(columns.pullRequest)}&"")=${formulaString(url)}`, signal)).map(refOf)
    },
  }
  if (columns.state) {
    const state = columns.state
    provider.setState = async (ref, id, { signal }: TicketOptions = {}) => {
      const known = await states(signal)
      if (!known.some(candidate => candidate.id === id)) throw new NotFoundError(`The Airtable column ${state} has no state ${id}. ${known.length ? `Use one of ${known.map(candidate => candidate.id).join(", ")}.` : "Pass the states option when the token cannot read the schema."}`, 404, "")
      await write(await required(ref, signal), { [state]: id }, signal)
    }
  }
  if (columns.description) {
    const description = columns.description
    provider.setChecklistItem = async (ref, item, done, { signal }: TicketOptions = {}) => {
      const record = await required(ref, signal)
      const current = text(field(record, description)) ?? ""
      const body = mapTasks(current, task => task.id === item ? done : task.done)
      if (body !== current) await write(record, { [description]: body }, signal)
    }
  }
  return provider
}

function field(record: AirtableRecord, name: string | undefined): unknown {
  return name && Object.hasOwn(record.fields, name) ? record.fields[name] : undefined
}

function formulaString(value: string): string {
  return `"${value.replace(/[\\"]/g, "\\$&").replace(/\r/g, "\\r").replace(/\n/g, "\\n")}"`
}

function column(field: string): string {
  return `{${field.replace(/[\\}]/g, "\\$&")}}`
}

function githubUrl(pull: ThreadRef): string {
  if (pull.forge !== "github" || !pull.number) throw new UnsupportedOperationError("Give airtableTickets() a pullRequestUrl option to find the pull requests of a forge other than github.com.")
  return `https://github.com/${pull.repo.owner}/${pull.repo.name}/pull/${pull.number}`
}

function text(value: unknown): string | undefined {
  if (typeof value === "string") return value || undefined
  if (typeof value === "number") return String(value)
  if (value && typeof value === "object" && "name" in value && typeof value.name === "string") return value.name
  return undefined
}

function date(value: unknown): Date | undefined {
  const parsed = typeof value === "string" ? new Date(value) : undefined
  return parsed && !Number.isNaN(parsed.getTime()) ? parsed : undefined
}

function toState(choice: string | { name: string, type?: TicketStateType }): TicketState {
  const { name: id, type } = typeof choice === "string" ? { name: choice, type: undefined } : choice
  return { id, name: id, type: type ?? stateType(id) }
}

function stateType(state: string): TicketStateType {
  if (/cancel|won'?t|not planned|duplicate|rejected/i.test(state)) return "canceled"
  if (/\bnot[ -]+(?:yet[ -]+)?(?:started|done|completed?|closed|shipped|merged|resolved)\b/i.test(state)) return "unstarted"
  if (/\b(?:done|completed?|closed|shipped|merged|resolved)\b/i.test(state)) return "completed"
  if (/\b(?:progress|doing|started|review|testing)\b/i.test(state)) return "started"
  if (/backlog|icebox|triage|someday/i.test(state)) return "backlog"
  return "unstarted"
}

function toPriority(value: string): TicketPriority | undefined {
  const level = /urgent|critical|p0/i.test(value) ? "urgent" : /high|p1/i.test(value) ? "high" : /medium|normal|p2/i.test(value) ? "medium" : /low|p3/i.test(value) ? "low" : undefined
  return level && { level, name: value }
}

function people(value: unknown): TicketPerson[] {
  return (Array.isArray(value) ? value : value ? [value] : []).flatMap((entry): TicketPerson[] => {
    if (typeof entry === "string") return entry ? [{ id: entry, login: entry, name: entry }] : []
    // SAFETY: Airtable returns a collaborator as an object with id, email and name; strings were handled above.
    const { id, email, name } = entry as { id?: string, email?: string, name?: string }
    return id || email ? [{ id: id ?? email!, login: email ?? name ?? id!, name }] : []
  })
}

function labelsOf(value: unknown): Label[] {
  const names = Array.isArray(value) ? value : typeof value === "string" ? value.split(",") : []
  return names.flatMap(entry => typeof entry === "string" && entry.trim() ? [{ name: entry.trim() }] : [])
}

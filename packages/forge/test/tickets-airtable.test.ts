import { InsufficientScopeError, RateLimitedError, TokenRevokedError, UnsupportedOperationError } from "forges"
import type { ThreadRef } from "forges"
import { describe, expect, it } from "vitest"

import { airtableTickets } from "../src/tickets.ts"

const token = "patSECRET.abcdef0123456789"
const description = ["Picking June selects 1 July.", "", "- [x] Ends on the last day", "- [ ] Week view keeps its range"].join("\n")

const record: { id: string, createdTime: string, fields: Record<string, unknown> } = {
  id: "recAAAAAAAAAAAAAA",
  createdTime: "2026-01-01T10:00:00.000Z",
  fields: {
    "Key": "NOR-142",
    "Title": "Month range selects the next month",
    "Description": description,
    "Status": "In progress",
    "Owner": [{ id: "usrX", email: "leo@example.com", name: "Leo" }],
    "Priority": "High",
    "Tags": ["bug", "calendar"],
    "PR": "https://github.com/acme/app/pull/14",
    "Modified": "2026-01-03T09:00:00.000Z",
  },
}
const fields = { key: "Key", title: "Title", description: "Description", state: "Status", assignee: "Owner", priority: "Priority", labels: "Tags", pullRequest: "PR", updatedAt: "Modified" }
const schema = { tables: [{ id: "tblT", name: "Tickets", fields: [{ id: "fldS", name: "Status", type: "singleSelect", options: { choices: [{ name: "Todo" }, { name: "In progress" }, { name: "Done" }, { name: "Won't do" }] } }] }] }

interface Call { method: string, url: URL, body?: any, headers: Headers }

function fake(handler: (call: Call) => Response | undefined = () => undefined, rows = [record]) {
  const calls: Call[] = []
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const call = { method: init?.method ?? "GET", url: new URL(String(input)), body: init?.body ? JSON.parse(String(init.body)) : undefined, headers: new Headers(init?.headers) }
    calls.push(call)
    const custom = handler(call)
    if (custom) return custom
    const path = call.url.pathname
    if (path === "/v0/meta/bases/appB/tables") return Response.json(schema)
    if (call.method === "PATCH") return Response.json(record)
    const id = /\/v0\/appB\/tblT\/(rec\w+)$/.exec(path)?.[1]
    if (id) return rows.find(row => row.id === id) ? Response.json(rows.find(row => row.id === id)) : Response.json({ error: { type: "NOT_FOUND" } }, { status: 404 })
    const formula = call.url.searchParams.get("filterByFormula") ?? ""
    const wanted = /="((?:[^"\\]|\\.)*)"$/.exec(formula)?.[1]?.replace(/\\(.)/g, "$1")
    return Response.json({ records: rows.filter(row => Object.values(row.fields).includes(wanted as string)) })
  }) as typeof globalThis.fetch
  return { calls, fetch }
}

function tracker(handler?: (call: Call) => Response | undefined, extra: Record<string, unknown> = {}, rows?: typeof record[]) {
  const { calls, fetch } = fake(handler, rows)
  return { calls, tickets: airtableTickets({ token, baseId: "appB", table: "tblT", fields, fetch, ...extra }) }
}

const ref = { source: "airtable", key: "NOR-142" }

describe("airtableTickets()", () => {
  it("reads a record as a ticket, with the states of the schema", async () => {
    const { tickets, calls } = tracker()
    expect(await tickets.get(ref)).toEqual({
      ref,
      sourceName: "Airtable",
      url: "https://airtable.com/appB/tblT/recAAAAAAAAAAAAAA",
      title: "Month range selects the next month",
      description,
      state: { id: "In progress", name: "In progress", type: "started" },
      states: [
        { id: "Todo", name: "Todo", type: "unstarted" },
        { id: "In progress", name: "In progress", type: "started" },
        { id: "Done", name: "Done", type: "completed" },
        { id: "Won't do", name: "Won't do", type: "canceled" },
      ],
      assignees: [{ id: "usrX", login: "leo@example.com", name: "Leo" }],
      priority: { level: "high", name: "High" },
      labels: [{ name: "bug" }, { name: "calendar" }],
      checklist: [{ id: "0", text: "Ends on the last day", done: true }, { id: "1", text: "Week view keeps its range", done: false }],
      pullRequests: [{ title: "https://github.com/acme/app/pull/14", state: "unknown", url: "https://github.com/acme/app/pull/14" }],
      createdAt: new Date("2026-01-01T10:00:00.000Z"),
      updatedAt: new Date("2026-01-03T09:00:00.000Z"),
    })
    expect(calls[0]!.headers.get("authorization")).toBe(`Bearer ${token}`)
  })

  it.each(["Not started", "Incomplete", "Unresolved", "Not done"])("keeps %s in the unstarted category", async (Status) => {
    const { tickets } = tracker(undefined, {}, [{ ...record, fields: { ...record.fields, Status } }])
    expect((await tickets.get(ref))?.state.type).toBe("unstarted")
  })

  it("reads a record by its id", async () => {
    const { tickets, calls } = tracker()
    expect((await tickets.get({ source: "airtable", key: "recAAAAAAAAAAAAAA" }))!.ref).toEqual(ref)
    expect(calls[0]!.url.pathname).toBe("/v0/appB/tblT/recAAAAAAAAAAAAAA")
  })

  it("reads a record with only a key and a title", async () => {
    const { tickets } = tracker(undefined, { fields: { key: "Key", title: "Title" } }, [{ id: "recBBBBBBBBBBBBBB", createdTime: "2026-01-02T00:00:00.000Z", fields: { Key: "NOR-1", Title: "Bare" } }])
    const ticket = await tickets.get({ source: "airtable", key: "NOR-1" })
    expect(ticket).toMatchObject({ title: "Bare", state: { id: "", type: "backlog" }, states: [], assignees: [], labels: [], checklist: [], pullRequests: [] })
    expect(ticket!.priority).toBeUndefined()
    expect(ticket!.description).toBeUndefined()
    expect(tickets.capabilities).toEqual({ events: true, setState: false, setChecklistItem: false })
    expect(tickets.setState).toBeUndefined()
    expect(tickets.setChecklistItem).toBeUndefined()
  })

  it("returns undefined for a missing record and for a ref of another tracker", async () => {
    const { tickets } = tracker()
    expect(await tickets.get({ source: "airtable", key: "NOR-999" })).toBeUndefined()
    expect(await tickets.get({ source: "airtable", key: "recZZZZZZZZZZZZZZ" })).toBeUndefined()
    expect(await tickets.get({ source: "linear", key: "NOR-142" })).toBeUndefined()
    await expect(tickets.events({ source: "airtable", key: "NOR-999" })).rejects.toMatchObject({ name: "NotFoundError" })
  })

  it("escapes the key in the formula", async () => {
    const { tickets, calls } = tracker()
    await tickets.get({ source: "airtable", key: "it's" })
    expect(calls[0]!.url.searchParams.get("filterByFormula")).toBe(`({Key}&"")="it's"`)
    await tickets.get({ source: "airtable", key: `x") , OR(TRUE(),"` })
    expect(calls[1]!.url.searchParams.get("filterByFormula")).toBe(String.raw`({Key}&"")="x\") , OR(TRUE(),\""`)
    await tickets.get({ source: "airtable", key: String.raw`a\"` + "\nb" })
    expect(calls[2]!.url.searchParams.get("filterByFormula")).toBe(String.raw`({Key}&"")="a\\\"\nb"`)
  })

  it("escapes a column name that holds a brace", async () => {
    const { tickets, calls } = tracker(undefined, { fields: { key: "Key} , TRUE(), {X", title: "Title" } })
    await tickets.get({ source: "airtable", key: "NOR-1" })
    expect(calls[0]!.url.searchParams.get("filterByFormula")).toBe(String.raw`({Key\} , TRUE(), {X}&"")="NOR-1"`)
  })

  it("has the creation and the last change as its history", async () => {
    const { tickets } = tracker()
    expect(await tickets.events(ref)).toEqual([
      { id: "NOR-142-created", ticket: ref, kind: "opened", at: new Date("2026-01-01T10:00:00.000Z"), summary: "created" },
      { id: "NOR-142-modified", ticket: ref, kind: "other", at: new Date("2026-01-03T09:00:00.000Z"), summary: "last modified" },
    ])
    const bare = tracker(undefined, { fields: { key: "Key", title: "Title" } }).tickets
    expect((await bare.events(ref)).map(event => event.kind)).toEqual(["opened"])
  })

  it("finds the tickets of a pull request by its URL", async () => {
    const { tickets, calls } = tracker()
    const pull = { forge: "github", repo: { owner: "acme", name: "app" }, kind: "pull_request", number: "14" } as ThreadRef
    expect(await tickets.forPullRequest(pull)).toEqual([ref])
    expect(calls[0]!.url.searchParams.get("filterByFormula")).toBe(`({PR}&"")="https://github.com/acme/app/pull/14"`)
    expect(await tickets.forPullRequest({ ...pull, number: "15" })).toEqual([])
    await expect(tickets.forPullRequest({ ...pull, forge: "gitlab" })).rejects.toBeInstanceOf(UnsupportedOperationError)
  })

  it("follows the pages of a listing", async () => {
    const { tickets, calls } = tracker((call) => {
      if (!call.url.searchParams.has("filterByFormula")) return undefined
      return call.url.searchParams.get("offset")
        ? Response.json({ records: [{ ...record, id: "recCCCCCCCCCCCCCC", fields: { ...record.fields, Key: "NOR-2" } }] })
        : Response.json({ records: [record], offset: "itr1" })
    }, { pullRequestUrl: () => "u" })
    const pull = { forge: "x", repo: { owner: "a", name: "b" }, kind: "pull_request", number: "1" } as ThreadRef
    expect((await tickets.forPullRequest(pull)).map(item => item.key)).toEqual(["NOR-142", "NOR-2"])
    expect(calls).toHaveLength(2)
  })

  it("sets a state that the schema lists, and rejects any other", async () => {
    const { tickets, calls } = tracker()
    await tickets.setState!(ref, "Done")
    const patch = calls.find(call => call.method === "PATCH")!
    expect(patch.url.pathname).toBe("/v0/appB/tblT/recAAAAAAAAAAAAAA")
    expect(patch.body).toEqual({ fields: { Status: "Done" } })
    await expect(tickets.setState!(ref, "Shipped")).rejects.toMatchObject({ name: "NotFoundError" })
    expect(calls.filter(call => call.method === "PATCH")).toHaveLength(1)
  })

  it("falls back to the states option when the token cannot read the schema", async () => {
    const denied = (call: Call) => call.url.pathname.startsWith("/v0/meta") ? Response.json({ error: { type: "INVALID_PERMISSIONS_OR_MODEL_NOT_FOUND" } }, { status: 403 }) : undefined
    const { tickets, calls } = tracker(denied, { states: ["Todo", { name: "In progress", type: "started" }, "Done"] })
    expect((await tickets.get(ref))!.states.map(state => [state.id, state.type])).toEqual([["Todo", "unstarted"], ["In progress", "started"], ["Done", "completed"]])
    await tickets.setState!(ref, "Done")
    expect(calls.filter(call => call.url.pathname.startsWith("/v0/meta"))).toHaveLength(1)
    const none = tracker(denied).tickets
    expect((await none.get(ref))!.states).toEqual([])
    await expect(none.setState!(ref, "Done")).rejects.toMatchObject({ name: "NotFoundError" })
  })

  it("ticks one checklist item and leaves the other lines", async () => {
    const { tickets, calls } = tracker()
    await tickets.setChecklistItem!(ref, "1", true)
    expect(calls.find(call => call.method === "PATCH")!.body).toEqual({ fields: { Description: description.replace("- [ ] Week", "- [x] Week") } })
    await tickets.setChecklistItem!(ref, "1", false)
    expect(calls.filter(call => call.method === "PATCH")).toHaveLength(1)
  })

  it("rejects with typed errors, and never puts the token in them", async () => {
    const errors: unknown[] = []
    for (const [status, type] of [[401, TokenRevokedError], [403, InsufficientScopeError], [429, RateLimitedError]] as const) {
      const { tickets } = tracker(call => call.url.pathname.startsWith("/v0/meta") ? undefined : new Response(JSON.stringify({ error: { message: "no" } }), { status, headers: { "retry-after": "30" } }))
      const error = await tickets.get(ref).then(() => undefined, error => error)
      expect(error).toBeInstanceOf(type)
      expect(error).toMatchObject({ status })
      errors.push(error)
    }
    expect(errors[2]).toMatchObject({ resetAt: expect.any(Date) })
    for (const error of errors as Error[]) expect(`${error.stack} ${error.message} ${JSON.stringify(error)}`).not.toContain(token)
  })
})

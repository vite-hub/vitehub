import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"

import { createClient } from "@libsql/client"
import { PGlite } from "@electric-sql/pglite"
import { drizzle } from "drizzle-orm/libsql"
import { drizzle as drizzlePostgres } from "drizzle-orm/pglite"
import * as v from "valibot"
import { describe, expect, it, vi } from "vitest"

import { createDrizzleFormsStore, formsPostgresTables, formsTables } from "../src/database.ts"
import { formsDiagnostics } from "../src/errors.ts"
import { createFormsInbox, createMemoryFormsStore, defineForm, handleFormRequest } from "../src/index.ts"

import type { FormSubmission } from "../src/index.ts"

async function drizzleStore() {
  const client = createClient({ url: ":memory:" })
  await client.executeMultiple(`${formsTables.join(";\n")};`)
  return createDrizzleFormsStore(drizzle({ client }))
}

async function postgresStore() {
  const client = new PGlite()
  await client.exec(`${formsPostgresTables.join(";\n")};`)
  return createDrizzleFormsStore(drizzlePostgres({ client }))
}

it("runs a keyed submission hook once across independent handlers sharing SQLite", async () => {
  const client = createClient({ url: ":memory:" })
  try {
    await client.executeMultiple(`${formsTables.join(";\n")};`)
    const firstStore = createDrizzleFormsStore(drizzle({ client }))
    const secondStore = createDrizzleFormsStore(drizzle({ client }))
    vi.resetModules()
    const { handleFormRequest: handleRetry } = await import("../src/handler.ts")
    const key = crypto.randomUUID()
    const request = () => new Request("https://site.test/form", { method: "POST", headers: { "content-type": "application/json", "idempotency-key": key }, body: JSON.stringify({ message: "Hi" }) })
    let signalStarted!: () => void
    const started = new Promise<void>(resolve => { signalStarted = resolve })
    let releaseHook!: () => void
    const finish = new Promise<void>(resolve => { releaseHook = resolve })
    const onSubmit = vi.fn<() => Promise<void>>(async () => {}).mockImplementationOnce(async () => {
      signalStarted()
      await finish
    })
    const email = vi.fn(async () => {})
    const form = defineForm({ schema: v.object({ message: v.string() }), onSubmit, notify: { email: { to: "owner@example.com" } } })
    const first = handleFormRequest("contact", form, request(), { store: firstStore, email })
    await started
    let retry: Response
    try {
      expect(await secondStore.list()).toEqual([])
      expect(await secondStore.get(key)).toBeUndefined()
      expect(await secondStore.setStatus(key, "spam", 1)).toBeUndefined()
      retry = await handleRetry("contact", form, request(), { store: secondStore, email })
    }
    finally {
      releaseHook()
      await first
    }
    expect(onSubmit).toHaveBeenCalledOnce()
    expect(retry.status).toBe(409)
    expect((await first).status).toBe(201)
    const replay = await handleRetry("contact", form, request(), { store: secondStore, email })
    expect(replay.status).toBe(201)
    expect(await replay.json()).toEqual({ id: key })
    expect(await secondStore.list()).toMatchObject([{ id: key, status: "open" }])
    expect(email).toHaveBeenCalledOnce()
  }
  finally {
    client.close()
  }
})

function submission(id: string, form: string, createdAt: number): FormSubmission {
  return { id, form, data: { message: id }, page: "/", anchor: id === "a" ? { selector: "p", exact: "x", prefix: "", suffix: "" } : null, user: null, status: "open", createdAt, updatedAt: createdAt }
}

describe.each([
  ["Drizzle SQLite", drizzleStore],
  ["Drizzle Postgres", postgresStore],
  ["memory", async () => createMemoryFormsStore()],
])("%s store", (_, create) => {
  const request = () => new Request("https://site.test/form", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ message: "Hi" }) })

  it("releases the reservation when a keyed hook responds or throws", async () => {
    const store = await create()
    const key = crypto.randomUUID()
    const onSubmit = vi.fn()
      .mockResolvedValueOnce(new Response("No drop", { status: 404 }))
      .mockRejectedValueOnce(new Error("hook failed"))
    const form = defineForm({ schema: v.object({ message: v.string() }), onSubmit })
    const send = () => {
      const incoming = request()
      incoming.headers.set("idempotency-key", key)
      return handleFormRequest("contact", form, incoming, { store })
    }
    expect((await send()).status).toBe(404)
    expect(await store.list()).toEqual([])
    await expect(send()).rejects.toThrow("hook failed")
    expect(await store.list()).toEqual([])
    expect((await send()).status).toBe(201)
    expect(await store.list()).toMatchObject([{ id: key }])
  })

  it.each([
    { name: "nested JSON", output: { message: "Hi", details: { items: [true, null, 3] }, zero: -0 }, expected: { message: "Hi", details: { items: [true, null, 3] }, zero: 0 }, text: 'details: {"items":[true,null,3]}' },
    { name: "null", output: null, expected: null, text: "value: null" },
  ])("uses the same $name output in hooks, email, and storage", async ({ output, expected, text }) => {
    const store = await create()
    const onSubmit = vi.fn()
    const email = vi.fn(async () => {})
    const form = defineForm({
      schema: v.pipe(v.object({ message: v.string() }), v.transform(() => output)),
      onSubmit,
      notify: { email: { to: "owner@example.com" } },
    })
    const response = await handleFormRequest("contact", form, request(), { store, email })
    expect(response.status).toBe(201)
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ data: expected }), expect.anything())
    expect(email).toHaveBeenCalledWith(expect.objectContaining({ text: expect.stringContaining(text) }))
    expect((await store.list())[0]?.data).toEqual(expected)
  })

  it.each([
    { name: "bigint", output: () => ({ value: 1n }) },
    { name: "Date", output: () => ({ value: new Date("2026-01-01") }) },
    { name: "Map", output: () => ({ value: new Map([["key", "value"]]) }) },
    { name: "non-finite number", output: () => ({ value: Infinity }) },
    { name: "undefined field", output: () => ({ value: undefined }) },
    { name: "undefined output", output: () => undefined },
    { name: "cycle", output: () => { const value: { self?: unknown } = {}; value.self = value; return value } },
  ])("rejects transformed $name before hooks, email, or storage", async ({ output }) => {
    const store = await create()
    const onSubmit = vi.fn()
    const email = vi.fn(async () => {})
    const form = defineForm({
      schema: v.pipe(v.object({ message: v.string() }), v.transform(() => output())),
      onSubmit,
      notify: { email: { to: "owner@example.com" } },
    })
    const response = await handleFormRequest("contact", form, request(), { store, email })
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ issues: [{ path: [], message: expect.stringContaining("JSON") }] })
    expect(onSubmit).not.toHaveBeenCalled()
    expect(email).not.toHaveBeenCalled()
    expect(await store.list()).toEqual([])
  })

  it("lists newest first, by form and status, and pages with before", async () => {
    const store = await create()
    for (const row of [submission("a", "contact", 1), submission("b", "contact", 2), submission("c", "feedback", 2), submission("d", "contact", 3)]) await store.insert(row)
    expect((await store.list()).map(row => row.id)).toEqual(["d", "c", "b", "a"])
    expect((await store.list({ form: "contact" })).map(row => row.id)).toEqual(["d", "b", "a"])
    expect((await store.list({ before: { createdAt: 2, id: "c" } })).map(row => row.id)).toEqual(["b", "a"])
    expect((await store.list({ limit: 1 })).map(row => row.id)).toEqual(["d"])
    expect(await store.get("a")).toEqual(submission("a", "contact", 1))
    expect(await store.get("missing")).toBeUndefined()
  })

  it("keeps the first submission of an id and says so", async () => {
    const store = await create()
    expect(await store.insert(submission("a", "contact", 1))).toBe(true)
    expect(await store.insert({ ...submission("a", "contact", 2), data: { message: "again" } })).toBe(false)
    expect(await store.list()).toEqual([submission("a", "contact", 1)])
  })

  it("changes the status through the inbox", async () => {
    const store = await create()
    await store.insert(submission("a", "contact", 1))
    const inbox = createFormsInbox(store, () => 50)
    const [error, done] = await inbox.setStatus("a", "done")
    expect(error).toBeUndefined()
    expect(done).toMatchObject({ status: "done", updatedAt: 50 })
    expect((await inbox.list({ status: "open" }))[1]).toEqual([])
    const [missing] = await inbox.get("nope")
    expect(missing?.message).toContain("No form submission has the id \"nope\"")
  })

  it("deletes only the submissions of one user", async () => {
    const store = await create()
    await store.insert({ ...submission("mine", "contact", 1), user: { id: "user-1", email: "ana@example.com" } })
    await store.insert({ ...submission("other", "contact", 2), user: { id: "user-10" } })
    await store.insert(submission("anonymous", "contact", 3))
    await store.deleteUser("user-1")
    await store.deleteUser("user-without-submissions")
    expect((await store.list()).map(row => row.id)).toEqual(["anonymous", "other"])
  })
})

it("releases the reservation when the final write of a keyed submission fails", async () => {
  const client = createClient({ url: ":memory:" })
  await client.executeMultiple(`${formsTables.join(";\n")};`)
  const database = drizzle({ client })
  let failNextUpdate = true
  const store = createDrizzleFormsStore(() => failNextUpdate
    ? new Proxy(database, {
        get(target, property, receiver) {
          if (property !== "update") return Reflect.get(target, property, receiver)
          failNextUpdate = false
          return () => { throw new Error("disk I/O error") }
        },
      })
    : database)
  const key = crypto.randomUUID()
  const onSubmit = vi.fn(async () => {})
  const form = defineForm({ schema: v.object({ message: v.string() }), onSubmit })
  const send = () => handleFormRequest("contact", form, new Request("https://site.test/form", { method: "POST", headers: { "content-type": "application/json", "idempotency-key": key }, body: JSON.stringify({ message: "Hi" }) }), { store, log: () => {} })

  const failed = await send()
  expect(failed.status).toBe(500)
  expect(await failed.json()).toMatchObject({ code: "FORMS_R0001" })

  const retry = await send()
  expect(retry.status).toBe(201)
  expect(await retry.json()).toEqual({ id: key })
  expect(await store.list()).toMatchObject([{ id: key, status: "open" }])
})

it("names the migration when the table is missing", async () => {
  const store = createDrizzleFormsStore(drizzle({ client: createClient({ url: ":memory:" }) }))
  const [error] = await createFormsInbox(store).list()
  expect(error).toMatchObject({
    code: "FORMS_TABLES_MISSING",
    fix: expect.stringMatching(/vitehub database generate.*vitehub database migrate/),
    why: "[vitehub] Forms could not list submissions: the Database has no `vitehub_form_submissions` table.",
  })
})

it("answers a form post without the Forms tables with the code and the fix", async () => {
  const store = createDrizzleFormsStore(drizzle({ client: createClient({ url: ":memory:" }) }))
  const log = vi.fn()
  const form = defineForm({ schema: v.object({ message: v.string() }) })
  const request = (browser = false) => new Request("https://site.test/_vitehub/forms/review", {
    method: "POST",
    headers: {
      "content-type": browser ? "application/x-www-form-urlencoded" : "application/json",
      ...browser ? { accept: "text/html" } : {},
      origin: "https://site.test",
      referer: "https://site.test/ai-workflows",
    },
    body: browser ? "message=Hi" : JSON.stringify({ message: "Hi" }),
  })

  const response = await handleFormRequest("review", form, request(), { store, log })
  expect(response.status).toBe(500)
  expect(await response.json()).toEqual({
    code: "FORMS_TABLES_MISSING",
    fix: expect.stringContaining("vitehub database migrate"),
    message: "[vitehub] Forms could not store a submission: the Database has no `vitehub_form_submissions` table.",
  })
  expect(log).toHaveBeenCalledWith("[vitehub] The review form could not store a submission.", expect.objectContaining({ code: "FORMS_TABLES_MISSING" }))

  const native = await handleFormRequest("review", form, request(true), { store, log })
  expect(native.status).toBe(303)
  expect(native.headers.get("location")).toBe("/ai-workflows?form=review.error")
})

it("does not run onSubmit when the Forms tables are missing, without an Idempotency-Key", async () => {
  const store = createDrizzleFormsStore(drizzle({ client: createClient({ url: ":memory:" }) }))
  const onSubmit = vi.fn()
  const form = defineForm({ schema: v.object({ message: v.string() }), onSubmit })
  const request = new Request("https://site.test/_vitehub/forms/review", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ message: "Hi" }) })
  const response = await handleFormRequest("review", form, request, { store, log: () => {} })
  expect(response.status).toBe(500)
  expect(await response.json()).toMatchObject({ code: "FORMS_TABLES_MISSING" })
  expect(onSubmit).not.toHaveBeenCalled()
})

it("keeps the Forms code that the Database lookup throws", async () => {
  const store = createDrizzleFormsStore(() => { throw formsDiagnostics.FORMS_DATABASE_MISSING({ database: "inbox" }) })
  const [error] = await createFormsInbox(store).list()
  expect(error).toMatchObject({ code: "FORMS_DATABASE_MISSING" })
})

it("keeps FORMS_R0001 for other Database errors", async () => {
  const client = createClient({ url: ":memory:" })
  await client.execute("CREATE TABLE `vitehub_form_submissions` (`id` text PRIMARY KEY NOT NULL)")
  const [error] = await createFormsInbox(createDrizzleFormsStore(drizzle({ client }))).list()
  expect(error).toMatchObject({ code: "FORMS_R0001", why: "[vitehub] Forms could not list submissions." })
})

describe("stuck pending reservation recovery", () => {
  it("recovers a stuck SQLite reservation across process restart via release or commit without repeating uncertain effects", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vitehub-forms-recovery-"))
    const url = `file:${join(dir, "forms.db")}`
    const releaseKey = crypto.randomUUID()
    const commitKey = crypto.randomUUID()
    const form = defineForm({
      schema: v.object({ message: v.string() }),
      onSubmit: async () => {},
    })
    const makeRequest = (key: string, message: string) => new Request("https://site.test/form", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": key },
      body: JSON.stringify({ message, _page: "/checkout" }),
    })

    try {
      const firstClient = createClient({ url })
      try {
        await firstClient.executeMultiple(`${formsTables.join(";\n")};`)
        const firstStore = createDrizzleFormsStore(drizzle({ client: firstClient }))
        for (const submission of [
          { id: releaseKey, data: { message: "retry-me" }, user: null, createdAt: 1_000 },
          { id: commitKey, data: { message: "already-charged" }, user: { id: "u-1", email: "a@example.com" }, createdAt: 2_000 },
        ]) {
          let signalReserved!: () => void
          const reserved = new Promise<void>(resolve => { signalReserved = resolve })
          const inserting = firstStore.insertWith(
            { ...submission, form: "contact", page: "/checkout", anchor: null, status: "open", updatedAt: submission.createdAt },
            () => new Promise<boolean>(() => { signalReserved() }),
          )
          await Promise.race([reserved, inserting.then(() => {
            throw new Error("Insert finished without reaching the reservation hook.")
          })])
        }
      }
      finally {
        firstClient.close()
      }

      const restartedClient = createClient({ url })
      try {
        const restartedStore = createDrizzleFormsStore(drizzle({ client: restartedClient }))
        const inbox = createFormsInbox(restartedStore, () => 62_000)

        const retryHook = vi.fn(async () => {})
        const guardedForm = defineForm({ schema: v.object({ message: v.string() }), onSubmit: retryHook })
        expect((await handleFormRequest("contact", guardedForm, makeRequest(releaseKey, "retry-me"), { store: restartedStore, now: () => 62_000 })).status).toBe(409)
        expect((await handleFormRequest("contact", guardedForm, makeRequest(commitKey, "already-charged"), { store: restartedStore, now: () => 62_000 })).status).toBe(409)
        expect(retryHook).not.toHaveBeenCalled()
        expect(await restartedStore.list()).toEqual([])

        const [listError, listed] = await inbox.reservations.list({ minAgeMs: 60_000 })
        expect(listError).toBeUndefined()
        expect(listed).toMatchObject([
          { id: releaseKey, form: "contact", phase: "reserved", ageMs: 61_000, createdAt: 1_000, updatedAt: 1_000 },
          { id: commitKey, form: "contact", phase: "reserved", ageMs: 60_000, createdAt: 2_000, updatedAt: 2_000 },
        ])
        expect(listed?.every(item => item.revision.length > 0)).toBe(true)

        const [staleError, staleResult] = await inbox.reservations.resolve(releaseKey, { expectedRevision: "wrong-revision", action: "release" })
        expect(staleError).toBeUndefined()
        expect(staleResult).toEqual({ resolved: false, reason: "revision_mismatch" })

        const [releaseError, released] = await inbox.reservations.resolve(releaseKey, { expectedRevision: listed![0]!.revision, action: "release" })
        expect(releaseError).toBeUndefined()
        expect(released).toEqual({ resolved: true, action: "release", id: releaseKey })

        const afterRelease = await handleFormRequest("contact", guardedForm, makeRequest(releaseKey, "retry-me"), { store: restartedStore, now: () => 63_000 })
        expect(afterRelease.status).toBe(201)
        expect(retryHook).toHaveBeenCalledOnce()

        const [commitError, committed] = await inbox.reservations.resolve(commitKey, { expectedRevision: listed![1]!.revision, action: "commit" })
        expect(commitError).toBeUndefined()
        expect(committed).toMatchObject({
          resolved: true,
          action: "commit",
          id: commitKey,
          submission: { id: commitKey, form: "contact", status: "open", data: { message: "already-charged" }, page: "/checkout", user: { id: "u-1", email: "a@example.com" }, updatedAt: 62_000 },
        })

        const replayAfterCommit = await handleFormRequest("contact", guardedForm, makeRequest(commitKey, "already-charged"), { store: restartedStore, now: () => 64_000 })
        expect(replayAfterCommit.status).toBe(201)
        expect(await replayAfterCommit.json()).toEqual({ id: commitKey })
        expect(retryHook).toHaveBeenCalledOnce()

        const conflictPayload = await handleFormRequest("contact", form, makeRequest(commitKey, "different"), { store: restartedStore, now: () => 64_000 })
        expect(conflictPayload.status).toBe(422)

        const [, remaining] = await inbox.reservations.list()
        expect(remaining).toEqual([])
      }
      finally {
        restartedClient.close()
      }
    }
    finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 20_000)

  it("handles legacy payload-less pending rows by allowing release and rejecting commit with payload_missing", async () => {
    const client = createClient({ url: ":memory:" })
    try {
      await client.executeMultiple(`${formsTables.join(";\n")};`)
      const legacyId = crypto.randomUUID()
      await client.execute({
        sql: "INSERT INTO vitehub_form_submissions (id, form, data, page, anchor, user, status, created_at, updated_at) VALUES (?, ?, ?, NULL, NULL, NULL, 'pending', ?, ?)",
        args: [legacyId, "contact", "null", 5_000, 5_000],
      })
      const store = createDrizzleFormsStore(drizzle({ client }))
      const listed = await store.reservations.list({ now: 15_000 })
      expect(listed).toEqual([{ id: legacyId, form: "contact", phase: "reserved", ageMs: 10_000, revision: "legacy:5000", createdAt: 5_000, updatedAt: 5_000 }])
      expect(await store.reservations.resolve(legacyId, { expectedRevision: "legacy:5000", action: "commit", now: 15_000 })).toEqual({ resolved: false, reason: "payload_missing" })
      expect(await store.reservations.resolve(legacyId, { expectedRevision: "legacy:5000", action: "release", now: 15_000 })).toEqual({ resolved: true, action: "release", id: legacyId })
      expect(await store.reservations.resolve(legacyId, { expectedRevision: "legacy:5000", action: "release", now: 15_000 })).toEqual({ resolved: false, reason: "not_found" })
    }
    finally {
      client.close()
    }
  })

  it.each([
    ["Drizzle SQLite", drizzleStore],
    ["Drizzle Postgres", postgresStore],
    ["memory", async () => createMemoryFormsStore()],
  ])("prevents a late-failing worker from clobbering a replacement reservation in %s store", async (_, create) => {
    const store = await create()
    const key = crypto.randomUUID()
    let startedFirst!: () => void
    const firstRunning = new Promise<void>(resolve => { startedFirst = resolve })
    let rejectFirst!: (error: Error) => void
    const firstHook = new Promise<boolean>((_, reject) => { rejectFirst = reject })

    const firstAttempt = store.insertWith(submission(key, "contact", 1_000), async () => {
      startedFirst()
      return await firstHook
    })
    await firstRunning

    const [firstReservation] = await store.reservations.list({ now: 11_000 })
    expect(firstReservation).toMatchObject({ id: key, phase: "reserved", ageMs: 10_000 })
    expect(await store.reservations.resolve(key, { expectedRevision: firstReservation!.revision, action: "release" })).toEqual({ resolved: true, action: "release", id: key })

    let startedSecond!: () => void
    const secondRunning = new Promise<void>(resolve => { startedSecond = resolve })
    let finishSecond!: (ok: boolean) => void
    const secondHook = new Promise<boolean>(resolve => { finishSecond = resolve })

    const secondAttempt = store.insertWith(submission(key, "contact", 12_000), async () => {
      startedSecond()
      return await secondHook
    })
    await secondRunning

    rejectFirst(new Error("timed out"))
    await expect(firstAttempt).rejects.toThrow("timed out")

    const active = await store.reservations.list({ now: 13_000 })
    expect(active).toHaveLength(1)
    expect(active[0]?.revision).not.toBe(firstReservation?.revision)

    finishSecond(true)
    expect(await secondAttempt).toBe(true)
    expect(await store.get(key)).toMatchObject({ id: key, status: "open", createdAt: 12_000 })
  })
})

it("uses composite indexes without temporary sorting for SQLite inbox list queries", () => {
  const sqlite = new DatabaseSync(":memory:")
  try {
    for (const statement of formsTables) sqlite.exec(statement)
    const plan = (query: string, ...params: string[]) => (sqlite.prepare(`EXPLAIN QUERY PLAN ${query}`).all(...params) as Array<{ detail: string }>).map(row => row.detail)

    const defaultPlan = plan("SELECT * FROM vitehub_form_submissions WHERE status <> 'pending' ORDER BY created_at DESC, id DESC LIMIT 100")
    expect(defaultPlan.join(" | ")).toContain("vitehub_form_submissions_created")
    expect(defaultPlan.join(" | ")).not.toContain("TEMP B-TREE")

    const formPlan = plan("SELECT * FROM vitehub_form_submissions WHERE status <> 'pending' AND form = ? ORDER BY created_at DESC, id DESC LIMIT 100", "contact")
    expect(formPlan.join(" | ")).toContain("vitehub_form_submissions_form")
    expect(formPlan.join(" | ")).not.toContain("TEMP B-TREE")

    const statusPlan = plan("SELECT * FROM vitehub_form_submissions WHERE status <> 'pending' AND status = ? ORDER BY created_at DESC, id DESC LIMIT 100", "open")
    expect(statusPlan.join(" | ")).toContain("vitehub_form_submissions_status")
    expect(statusPlan.join(" | ")).not.toContain("TEMP B-TREE")

    const formStatusPlan = plan("SELECT * FROM vitehub_form_submissions WHERE status <> 'pending' AND form = ? AND status = ? ORDER BY created_at DESC, id DESC LIMIT 100", "contact", "open")
    expect(formStatusPlan.join(" | ")).toContain("vitehub_form_submissions_form_status")
    expect(formStatusPlan.join(" | ")).not.toContain("TEMP B-TREE")

    const reservationPlan = plan("SELECT * FROM vitehub_form_submissions WHERE status = 'pending' AND form = ? ORDER BY created_at ASC, id ASC LIMIT 100", "contact")
    expect(reservationPlan.join(" | ")).toContain("vitehub_form_submissions_form_status")
    expect(reservationPlan.join(" | ")).not.toContain("TEMP B-TREE")

    const agedReservationPlan = plan("SELECT * FROM vitehub_form_submissions WHERE status = 'pending' AND form = ? AND created_at <= ? ORDER BY created_at ASC, id ASC LIMIT 100", "contact", "1000")
    expect(agedReservationPlan.join(" | ")).toContain("vitehub_form_submissions_form_status")
    expect(agedReservationPlan.join(" | ")).not.toContain("TEMP B-TREE")

    const deleteUserPlan = plan("DELETE FROM vitehub_form_submissions WHERE user IS NOT NULL AND json_extract(user, '$.id') = ?", "u1")
    expect(deleteUserPlan.join(" | ")).toContain("vitehub_form_submissions_user_id")
  }
  finally {
    sqlite.close()
  }
})

it("uses the (form, status, created_at, id) composite index for Postgres inbox and reservation queries", async () => {
  const client = new PGlite()
  try {
    await client.exec(`${formsPostgresTables.join(";\n")};`)
    await client.exec("SET enable_seqscan = off;")

    const explain = async (sql: string, params: unknown[]) => {
      const result = await client.query<{ "QUERY PLAN": string }>(`EXPLAIN ${sql}`, params)
      return result.rows.map(row => row["QUERY PLAN"]).join("\n")
    }

    const formStatusPlan = await explain(
      "SELECT * FROM vitehub_form_submissions WHERE status <> 'pending' AND form = $1 AND status = $2 ORDER BY created_at DESC, id DESC LIMIT 20",
      ["contact", "open"],
    )
    expect(formStatusPlan).toContain("vitehub_form_submissions_form_status")
    expect(formStatusPlan).not.toContain("Sort")

    const reservationPlan = await explain(
      "SELECT * FROM vitehub_form_submissions WHERE status = 'pending' AND form = $1 ORDER BY created_at ASC, id ASC LIMIT 20",
      ["contact"],
    )
    expect(reservationPlan).toContain("vitehub_form_submissions_form_status")
    expect(reservationPlan).not.toContain("Sort")

    const deleteUserPlan = await explain(
      "DELETE FROM vitehub_form_submissions WHERE \"user\" IS NOT NULL AND ((\"user\")::jsonb ->> 'id') = $1",
      ["u1"],
    )
    expect(deleteUserPlan).toContain("vitehub_form_submissions_user_id")
  }
  finally {
    await client.close()
  }
})

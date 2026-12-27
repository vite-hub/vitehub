import type { InArgs, InStatement } from "@libsql/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { consoleOrigin, consoleTestSecret, openConsoleDatabase } from "./support/database.ts"

const state = vi.hoisted(() => ({ db: undefined as unknown, sessionUser: undefined as { id: string, name: string, email: string } | undefined, sessionTeam: "" }))

vi.mock("vite-hub/database", () => ({ useDatabase: () => ({ db: state.db }) }))
vi.mock("vite-hub/auth/server", () => ({
  checkAuthMember: async () => [undefined, undefined],
  withAuthorization: (_required: boolean, handler: (request: Request, authorization: unknown) => Promise<Response>) => async (request: Request) => state.sessionUser
    ? handler(request, { session: { activeOrganizationId: state.sessionTeam }, user: state.sessionUser })
    : Response.json({ message: "Unauthorized." }, { status: 401 }),
}))

const { createConsoleApiKey } = await import("../src/api-keys.ts")
const { createConsoleProjectStore } = await import("../src/projects.ts")
const { consoleEnvValues, parseEnvKey, readConsoleEnvConfig, rotateConsoleEnvValues } = await import("../src/env-values.ts")
const { default: envIndex } = await import("../server/api/projects/[id]/env/index.get.ts")
const { default: envRoute } = await import("../server/api/projects/[id]/env/[...path].ts")

const envKey = "e".repeat(64)
const canary = "canary-value-7f3a9c"

beforeEach(() => {
  vi.stubEnv("VITEHUB_CONSOLE_SECRET", consoleTestSecret)
  vi.stubEnv("VITEHUB_CONSOLE_ENV_VALUES", "1")
  vi.stubEnv("VITEHUB_CONSOLE_ENV_KEY", envKey)
  state.sessionUser = undefined
})
afterEach(() => vi.unstubAllEnvs())

function call(token: string | undefined, method: string, path: string, body?: unknown): Promise<Response> {
  const request = new Request(`${consoleOrigin}${path}`, {
    method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  return (/\/env\/?$/.test(path) ? envIndex : envRoute).fetch(request)
}

interface ActivityEvent {
  action: string
  outcome: string
  operation: string
  operationId: string
  actor: { id: string, kind: string }
  target?: { id: string }
}

async function setup() {
  const { db, rows } = await openConsoleDatabase({
    seed: {
      users: [["u-ada", "Ada"], ["u-bob", "Bob"]],
      teams: [["t-ada", "Ada's team", "t-ada"], ["t-other", "Other team", "t-other"]],
      members: [["m1", "t-ada", "u-ada", "owner"], ["m2", "t-ada", "u-bob", "member"], ["m3", "t-other", "u-bob", "owner"]],
    },
  })
  state.db = db
  const projects = createConsoleProjectStore(db, consoleTestSecret, "t-ada")
  const app = (await projects.create({ url: "https://app.example.com", createdBy: "u-ada" }))!
  const other = (await projects.create({ url: "https://other.example.com", createdBy: "u-ada" }))!
  const key = async (userId: string, projectIds?: string[], teamId = "t-ada") => (await createConsoleApiKey(db, { name: "CLI", projectIds, teamId, userId }))!
  const env = (token: string | undefined, method: string, subPath: string, body?: unknown, projectId = app.id) =>
    call(token, method, `/api/projects/${projectId}/env${subPath}`, body)
  const activity = async (token: string, name: string, stage = "production", projectId = app.id) =>
    (await (await env(token, "GET", `/${stage}/${name}/activity`, undefined, projectId)).json() as { events: ActivityEvent[] }).events
  return { activity, app, env, key, other, rows }
}

describe("Console env values", () => {
  it("stores no values by default and says so on every route", async () => {
    const { env, key } = await setup()
    vi.stubEnv("VITEHUB_CONSOLE_ENV_VALUES", "")
    const owner = (await key("u-ada")).key
    for (const [method, path, body] of [
      ["GET", ""],
      ["GET", "/production"],
      ["PUT", "/production/API_TOKEN", { value: canary }],
      ["POST", "/production/reveal", {}],
    ] as const) {
      const response = await env(owner, method, path, body)
      expect(response.status).toBe(404)
      const problem = await response.json() as { code: string, message: string }
      expect(problem.code).toBe("CONSOLE_ENV_VALUES_OFF")
      expect(problem.message).toContain("does not store env values")
      expect(problem.message).toContain("VITEHUB_CONSOLE_ENV_VALUES=1")
      expect(problem.message).not.toContain("console.vitehub.dev")
    }
    expect(readConsoleEnvConfig({})).toEqual({ state: "off" })
    expect(readConsoleEnvConfig({ VITEHUB_CONSOLE_ENV_VALUES: "1" })).toMatchObject({ state: "misconfigured" })
    expect(readConsoleEnvConfig({ VITEHUB_CONSOLE_ENV_VALUES: "1", VITEHUB_CONSOLE_ENV_KEY: "short" })).toMatchObject({ state: "misconfigured" })
    expect(parseEnvKey(btoa(String.fromCharCode(...new Uint8Array(32).fill(7))))).toEqual(new Uint8Array(32).fill(7))
    vi.stubEnv("VITEHUB_CONSOLE_ENV_KEY", "")
    vi.stubEnv("VITEHUB_CONSOLE_ENV_VALUES", "1")
    expect((await env(owner, "GET", "/production")).status).toBe(500)
  })

  it("sets, lists, reveals, and deletes a value as an owner, and lists no value", async () => {
    const { env, key, rows } = await setup()
    const owner = (await key("u-ada")).key
    expect(await (await env(owner, "GET", "")).json()).toEqual({ stages: ["production", "preview"] })

    expect((await env(owner, "PUT", "/production/API_TOKEN", { value: canary })).status).toBe(201)
    expect((await env(owner, "PUT", "/production/API_TOKEN", { value: `${canary}-2` })).status).toBe(200)
    expect((await env(owner, "PUT", "/staging/DATABASE_URL", { value: "libsql://db" })).status).toBe(201)

    const listed = await env(owner, "GET", "/production")
    const listText = await listed.text()
    expect(listText).not.toContain(canary)
    expect(JSON.parse(listText)).toMatchObject({ canReveal: true, stage: "production", stages: ["production", "preview", "staging"], variables: [{ name: "API_TOKEN" }] })

    const revealed = await env(owner, "POST", "/production/reveal", { names: ["API_TOKEN"] })
    expect(await revealed.json()).toEqual({ stage: "production", values: { API_TOKEN: `${canary}-2` } })
    expect(await (await env(owner, "POST", "/staging/reveal", {})).json()).toEqual({ stage: "staging", values: { DATABASE_URL: "libsql://db" } })

    expect(JSON.stringify(await rows("select * from vitehub_env_secrets"))).not.toContain(canary)

    expect((await env(owner, "DELETE", "/production/API_TOKEN")).status).toBe(204)
    expect((await env(owner, "DELETE", "/production/API_TOKEN")).status).toBe(404)
    expect(await (await env(owner, "GET", "/production")).json()).toMatchObject({ variables: [] })
  })

  it("logs each write and reveal with its actor and no value", async () => {
    const { activity, env, key, rows } = await setup()
    const created = await key("u-ada")
    await env(created.key, "PUT", "/production/API_TOKEN", { value: canary })
    await env(created.key, "POST", "/production/reveal", { names: ["API_TOKEN"] })
    state.sessionUser = { email: "ada@example.com", id: "u-ada", name: "Ada" }
    state.sessionTeam = "t-ada"
    await env(undefined, "DELETE", "/production/API_TOKEN")

    const events = await activity(created.key, "API_TOKEN")
    expect(events.map(event => [event.action, event.outcome, event.operation, event.actor.kind, event.actor.id, event.target?.id])).toEqual([
      ["remove", "succeeded", "console.delete", "user", "u-ada", undefined],
      ["resolve", "succeeded", "console.reveal", "agent", `api-key:${created.apiKey.id}`, "u-ada"],
      ["resolve", "started", "console.reveal", "agent", `api-key:${created.apiKey.id}`, "u-ada"],
      ["replace", "succeeded", "console.set", "agent", `api-key:${created.apiKey.id}`, "u-ada"],
    ])
    expect(events[1]!.operationId).toBe(events[2]!.operationId)
    expect(JSON.stringify(await rows("select * from vitehub_env_activity"))).not.toContain(canary)
  })

  it("lets a member see names but not set, delete, reveal, or read activity", async () => {
    const { env, key } = await setup()
    const owner = (await key("u-ada")).key
    await env(owner, "PUT", "/production/API_TOKEN", { value: canary })
    const member = (await key("u-bob")).key
    const listed = await env(member, "GET", "/production")
    expect(listed.status).toBe(200)
    expect(await listed.json()).toMatchObject({ canReveal: false, variables: [{ name: "API_TOKEN" }] })
    for (const [method, path, body] of [
      ["POST", "/production/reveal", { names: ["API_TOKEN"] }],
      ["PUT", "/production/API_TOKEN", { value: "other" }],
      ["DELETE", "/production/API_TOKEN"],
      ["GET", "/production/API_TOKEN/activity"],
    ] as const) {
      const response = await env(member, method, path, body)
      expect(response.status).toBe(403)
      expect(await response.text()).not.toContain(canary)
    }
    expect(await (await env(owner, "POST", "/production/reveal", {})).json()).toMatchObject({ values: { API_TOKEN: canary } })
  })

  it("keeps an API key to its team and its projects", async () => {
    const { app, env, key, other } = await setup()
    const owner = (await key("u-ada")).key
    await env(owner, "PUT", "/production/API_TOKEN", { value: canary }, other.id)
    const scoped = (await key("u-ada", [app.id])).key
    expect((await env(scoped, "GET", "/production")).status).toBe(200)
    const outside = await env(scoped, "POST", "/production/reveal", {}, other.id)
    expect(outside.status).toBe(404)
    expect(await outside.text()).not.toContain(canary)
    const otherTeam = (await key("u-bob", undefined, "t-other")).key
    expect((await env(otherTeam, "GET", "/production", undefined, other.id)).status).toBe(404)
    expect((await env("vhk_unknown", "GET", "/production", undefined, other.id)).status).toBe(401)
  })

  it("reads a keyring from VITEHUB_CONSOLE_ENV_KEYS, current key first, and refuses both variables at once", () => {
    const next = "f".repeat(64)
    const on = { VITEHUB_CONSOLE_ENV_VALUES: "1" }
    expect(readConsoleEnvConfig({ ...on, VITEHUB_CONSOLE_ENV_KEY: envKey })).toEqual({ keys: [new Uint8Array(32).fill(0xEE)], state: "on" })
    expect(readConsoleEnvConfig({ ...on, VITEHUB_CONSOLE_ENV_KEYS: ` ${next} , ${envKey} ` })).toEqual({ keys: [new Uint8Array(32).fill(0xFF), new Uint8Array(32).fill(0xEE)], state: "on" })
    expect(readConsoleEnvConfig({ ...on, VITEHUB_CONSOLE_ENV_KEYS: `${next},` })).toMatchObject({ problem: expect.stringContaining("Key 2"), state: "misconfigured" })
    expect(readConsoleEnvConfig({ ...on, VITEHUB_CONSOLE_ENV_KEY: envKey, VITEHUB_CONSOLE_ENV_KEYS: next })).toMatchObject({ problem: expect.stringContaining("not both"), state: "misconfigured" })
  })

  it("rotates every stored value to the new key, so the old key can go", async () => {
    const { env, key, other, rows } = await setup()
    const owner = (await key("u-ada")).key
    await env(owner, "PUT", "/production/API_TOKEN", { value: canary })
    await env(owner, "PUT", "/staging/DATABASE_URL", { value: "libsql://db" }, other.id)
    const sealedWithOld = JSON.stringify(await rows("select payload from vitehub_env_secrets order by key"))

    const next = "f".repeat(64)
    vi.stubEnv("VITEHUB_CONSOLE_ENV_KEY", "")
    vi.stubEnv("VITEHUB_CONSOLE_ENV_KEYS", `${next},${envKey}`)
    const info = vi.spyOn(console, "info").mockImplementation(() => {})
    expect(await (await env(owner, "POST", "/production/reveal", {})).json()).toEqual({ stage: "production", values: { API_TOKEN: canary } })
    expect(info).toHaveBeenCalledWith(expect.stringContaining("sealed 2 values again"))
    expect(JSON.stringify(await rows("select payload from vitehub_env_secrets order by key"))).not.toBe(sealedWithOld)

    vi.stubEnv("VITEHUB_CONSOLE_ENV_KEYS", "")
    vi.stubEnv("VITEHUB_CONSOLE_ENV_KEY", next)
    expect(await (await env(owner, "POST", "/production/reveal", {})).json()).toEqual({ stage: "production", values: { API_TOKEN: canary } })
    expect(await (await env(owner, "POST", "/staging/reveal", {}, other.id)).json()).toEqual({ stage: "staging", values: { DATABASE_URL: "libsql://db" } })
    vi.stubEnv("VITEHUB_CONSOLE_ENV_KEY", envKey)
    expect(await (await env(owner, "POST", "/production/reveal", {})).json()).toMatchObject({ code: "CONSOLE_ENV_KEY_MISSING" })
  })

  it("answers CONSOLE_ENV_KEY_MISSING when the keyring cannot open a value, and logs the reveal as failed", async () => {
    const { activity, env, key } = await setup()
    const owner = (await key("u-ada")).key
    await env(owner, "PUT", "/production/API_TOKEN", { value: canary })
    vi.stubEnv("VITEHUB_CONSOLE_ENV_KEY", "f".repeat(64))
    await env(owner, "PUT", "/production/ANOTHER", { value: "another-value-1b2c" })

    for (const body of [{ names: ["API_TOKEN"] }, {}]) {
      const response = await env(owner, "POST", "/production/reveal", body)
      const text = await response.text()
      expect(response.status).toBe(500)
      expect(JSON.parse(text)).toMatchObject({
        code: "CONSOLE_ENV_KEY_MISSING",
        docs: "https://vitehub.dev/docs/development/diagnostics/console_env_key_missing",
        fix: expect.stringContaining("VITEHUB_CONSOLE_ENV_KEYS"),
        message: expect.stringContaining("API_TOKEN"),
        ok: false,
        status: 500,
      })
      expect(text).not.toContain(canary)
      expect(text).not.toContain("another-value-1b2c")
    }

    const events = await activity(owner, "API_TOKEN")
    expect(events.map(event => [event.action, event.outcome])).toEqual([
      ["resolve", "failed"],
      ["resolve", "started"],
      ["resolve", "failed"],
      ["resolve", "started"],
      ["replace", "succeeded"],
    ])
    expect(events[0]!.operationId).toBe(events[1]!.operationId)
    expect((await activity(owner, "ANOTHER")).map(event => [event.action, event.outcome])).toEqual([
      ["resolve", "failed"],
      ["resolve", "started"],
      ["replace", "succeeded"],
    ])
  })

  it("refuses bad stages and names", async () => {
    const { env, key } = await setup()
    const owner = (await key("u-ada")).key
    expect((await env(owner, "GET", "/..%2Fsecrets")).status).toBe(400)
    expect((await env(owner, "PUT", "/production/1BAD", { value: "x" })).status).toBe(400)
    expect((await env(owner, "PUT", "/production/OK", { value: 1 })).status).toBe(400)
  })

  it.each(["audit", "payload"])("preserves reveal audit ordering on %s failure", async (failure) => {
    const { client, db, rows } = await openConsoleDatabase({
      seed: {
        users: [["u-ada", "Ada"]],
        teams: [["t-ada", "Ada's team", "t-ada"]],
        members: [["m1", "t-ada", "u-ada", "owner"]],
      },
    })
    state.db = db
    const projects = createConsoleProjectStore(db, consoleTestSecret, "t-ada")
    const app = (await projects.create({ url: "https://audit.example.com", createdBy: "u-ada" }))!
    const owner = (await createConsoleApiKey(db, { name: "CLI", teamId: "t-ada", userId: "u-ada" }))!.key
    expect((await call(owner, "PUT", `/api/projects/${app.id}/env/production/SECRET_A`, { value: canary })).status).toBe(201)

    let sawSecretPayloadSelect = false
    const origExecute = client.execute.bind(client)
    const origBatch = client.batch.bind(client)
    const sqlOf = (stmt: unknown) => typeof stmt === "string" ? stmt : Array.isArray(stmt) ? String(stmt[0] ?? "") : stmt instanceof Object && "sql" in stmt ? String(Reflect.get(stmt, "sql")) : ""
    const isActivityInsert = (sql: string) => /INSERT INTO vitehub_env_activity/i.test(sql)
    const isSecretPayloadSelect = (sql: string) => /SELECT\s+key,\s*payload,\s*revision\s+FROM\s+vitehub_env_secrets/i.test(sql)
    function inspectStatement(stmt: unknown) {
      const sqlText = sqlOf(stmt)
      if (failure === "audit" && isActivityInsert(sqlText)) throw new Error("audit store unavailable")
      if (isSecretPayloadSelect(sqlText)) {
        sawSecretPayloadSelect = true
        throw new Error("payload store unavailable")
      }
    }
    client.execute = async (stmt: InStatement, args?: InArgs) => {
      inspectStatement(stmt)
      return typeof stmt === "string" ? origExecute(stmt, args) : origExecute(stmt)
    }
    client.batch = async (stmts, mode) => {
      stmts.forEach(inspectStatement)
      return origBatch(stmts, mode)
    }

    await expect(call(owner, "POST", `/api/projects/${app.id}/env/production/reveal`, { names: ["SECRET_A"] })).rejects.toMatchObject({ cause: expect.objectContaining({ message: `${failure} store unavailable` }) })
    expect(sawSecretPayloadSelect).toBe(failure === "payload")
    client.execute = origExecute
    client.batch = origBatch
    const events = await rows("select json_extract(payload, '$.outcome') as outcome from vitehub_env_activity where key = 'SECRET_A' and json_extract(payload, '$.operation') = 'console.reveal' order by rowid")
    expect(events.map(event => event.outcome)).toEqual(failure === "payload" ? ["started", "failed"] : [])
  })

  it("rotates across many namespaces in batched chunks, skips already-rotated rows in 1 batch, and preserves concurrent writes", async () => {
    const { client, db, rows } = await openConsoleDatabase()
    const envDb = db as unknown as Parameters<typeof rotateConsoleEnvValues>[0]
    const oldKey = new Uint8Array(32).fill(0x11)
    const newKey = new Uint8Array(32).fill(0x22)

    expect(await rotateConsoleEnvValues(envDb, [newKey, oldKey])).toEqual({ namespaces: 0, rotated: 0, skipped: 0 })

    for (let project = 0; project < 13; project++) {
      const store = consoleEnvValues(envDb, [oldKey], `proj-${project}`).stage("production")
      for (let item = 0; item < 5; item++) {
        await store.secrets.replace({ expectedRevision: null, key: `VAR_${item}`, value: `val-${project}-${item}` })
      }
    }
    await consoleEnvValues(envDb, [newKey], "proj-current").stage("production").secrets.replace({
      expectedRevision: null,
      key: "ALREADY_NEW",
      value: "fresh-val",
    })

    const batchSizes: number[] = []
    const origExecute = client.execute.bind(client)
    const origBatch = client.batch.bind(client)
    let executeCount = 0
    let batchCount = 0
    let injectedConflict = false
    client.execute = async (stmt: InStatement, args?: InArgs) => {
      executeCount++
      return typeof stmt === "string" ? origExecute(stmt, args) : origExecute(stmt)
    }
    client.batch = async (stmts, mode) => {
      batchCount++
      batchSizes.push(stmts.length)
      if (!injectedConflict && stmts.some(stmt => typeof stmt === "object" && !Array.isArray(stmt) && /UPDATE vitehub_env_secrets/i.test(stmt.sql))) {
        injectedConflict = true
        await origExecute({
          args: ["concurrent-rev", "v2:0000000000000000:concurrent", "proj-0:production", "VAR_0"],
          sql: "UPDATE vitehub_env_secrets SET revision = ?, payload = ? WHERE namespace = ? AND key = ?",
        })
      }
      return origBatch(stmts, mode)
    }

    const rotated = await rotateConsoleEnvValues(envDb, [newKey, oldKey])
    expect(rotated).toEqual({ namespaces: 14, rotated: 64, skipped: 2 })
    expect(injectedConflict).toBe(true)
    expect(executeCount).toBe(0)
    expect(batchSizes).toEqual([2, 50, 15])

    const [conflicted] = await rows("select revision, payload from vitehub_env_secrets where namespace = 'proj-0:production' and key = 'VAR_0'")
    expect(conflicted).toMatchObject({ payload: "v2:0000000000000000:concurrent", revision: "concurrent-rev" })
    await consoleEnvValues(envDb, [newKey], "proj-0").stage("production").secrets.replace({
      expectedRevision: "concurrent-rev",
      key: "VAR_0",
      value: "updated-val-0",
    })

    executeCount = 0
    batchCount = 0
    batchSizes.length = 0
    const steady = await rotateConsoleEnvValues(envDb, [newKey, oldKey])
    expect(steady).toEqual({ namespaces: 14, rotated: 0, skipped: 66 })
    expect(executeCount).toBe(0)
    expect(batchCount).toBe(1)
    expect(batchSizes).toEqual([2])

    client.execute = origExecute
    client.batch = origBatch

    const revealed = await consoleEnvValues(envDb, [newKey], "proj-12").reveal("production", { actor: { id: "u1", kind: "user" } })
    expect(revealed).toEqual({
      ok: true,
      values: {
        VAR_0: "val-12-0",
        VAR_1: "val-12-1",
        VAR_2: "val-12-2",
        VAR_3: "val-12-3",
        VAR_4: "val-12-4",
      },
    })
  })
})

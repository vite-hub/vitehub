import { readdirSync, readFileSync } from "node:fs"

import { createClient } from "@libsql/client"
import { PGlite } from "@electric-sql/pglite"
import { drizzle as drizzleD1 } from "drizzle-orm/d1"
import { drizzle } from "drizzle-orm/libsql"
import { drizzle as drizzlePostgres } from "drizzle-orm/pglite"
import { Miniflare } from "miniflare"
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest"

import { splitSqlStatements } from "../../database/src/internal/migration-sql.ts"

import { flagsConsoleSection } from "../src/console.ts"
import { createDrizzleFlagsStore, flagsPostgresTables, flagsTableNames, flagsTables } from "../src/database.ts"
import { parseCachedFlagRuleJson, percentBucket } from "../src/evaluate.ts"
import { defineFlags, setFlagChoice, useFlags } from "../src/index.ts"
import { flagsOperations } from "../src/operations.ts"
import { clearFlagRule, explainFlag, handleFlagsRequest, installFlags, listFlags, readPublicFlags, setFlagRule } from "../src/runtime.ts"
import { createFlagsState } from "../src/vue.ts"

import type { InStatement } from "@libsql/client"

import type { FlagsStore } from "../src/database.ts"

const definition = defineFlags({
  newEditor: { description: "The block editor", default: false, public: true, userChoice: true },
  listLayout: { values: ["list", "grid"], default: "list", public: true },
  fastImport: { default: ({ user }) => user?.role?.split(",").includes("admin") ?? false },
  internalTool: { default: false },
  betaSearch: { default: false, userChoice: true },
})

const ada = { id: "ada", role: "user" }
const grace = { id: "grace", role: "admin,user" }

async function sqliteStore(): Promise<FlagsStore> {
  const client = createClient({ url: ":memory:" })
  await client.executeMultiple(`${flagsTables.join(";\n")};`)
  return createDrizzleFlagsStore(drizzle({ client }))
}

const migrations = new URL("../examples/nuxt/server/databases/default/migrations/", import.meta.url)
let worker: Miniflare
let pglite: PGlite

beforeAll(async () => {
  worker = new Miniflare({ compatibilityDate: "2026-07-14", d1Databases: ["DB"], modules: true, script: "export default { fetch() { return new Response('flags d1 test') } }" })
  const database = await worker.getD1Database("DB")
  const migration = readdirSync(migrations).flatMap(folder => splitSqlStatements(readFileSync(new URL(`${folder}/migration.sql`, migrations), "utf8")))
  await database.batch(migration.map(statement => database.prepare(statement)))
  pglite = new PGlite()
  await pglite.exec(`${flagsPostgresTables.join(";\n")};`)
}, 120_000)

afterAll(async () => {
  await Promise.all([worker?.dispose(), pglite?.close()])
})

async function d1Store(): Promise<FlagsStore> {
  const database = await worker.getD1Database("DB")
  await database.batch(Object.values(flagsTableNames).map(name => database.prepare(`DELETE FROM \`${name}\``)))
  return createDrizzleFlagsStore(drizzleD1(database))
}

async function postgresStore(): Promise<FlagsStore> {
  await pglite.exec(`TRUNCATE ${Object.values(flagsTableNames).map(name => `"${name}"`).join(", ")};`)
  return createDrizzleFlagsStore(drizzlePostgres({ client: pglite }))
}

function counted(store: FlagsStore): FlagsStore & { reads: number } {
  const wrapped = { ...store, reads: 0, read: async (userId: string | null, name?: string) => {
    wrapped.reads++
    return await store.read(userId, name)
  } }
  return wrapped
}

describe.each([["SQLite", sqliteStore], ["D1", d1Store], ["Postgres", postgresStore]])("flags on %s", (_, createStore) => {
  async function install(users: Record<string, typeof ada> = {}) {
    const store = counted(await createStore())
    installFlags({ definition, store, readUser: async request => users[(request as Request).headers.get("x-user") ?? ""] ?? null })
    return store
  }

  it("converts boolean text only for boolean flags in flags.set", async () => {
    installFlags({ definition: defineFlags({ mode: { values: ["auto", "true", "false"], default: "auto" }, enabled: { default: false } }), store: await createStore() })
    const set = flagsOperations.find(operation => operation.name === "flags.set")!
    for (const value of ["true", "false"]) {
      await expect(set.run({ flag: "mode", value }, {} as never)).resolves.toMatchObject({ rule: { value } })
      await expect(set.run({ flag: "enabled", value }, {} as never)).resolves.toMatchObject({ rule: { value: value === "true" } })
    }
  })

  it("reads only the requested rule and user choice for an explanation", async () => {
    const store = await install()
    await store.setRule("internalTool", { value: true })
    await store.setChoice("betaSearch", ada.id, true)
    await store.setChoice("newEditor", ada.id, true)
    await store.setChoice("newEditor", grace.id, false)
    const read = vi.spyOn(store, "read")

    expect((await explainFlag("newEditor", ada))[1]).toMatchObject({ source: "choice", value: true })
    expect(read).toHaveBeenCalledExactlyOnceWith(ada.id, "newEditor")
    expect(await read.mock.results[0]!.value).toEqual({ rules: new Map(), choices: new Map([["newEditor", true]]) })

    await store.setRule("newEditor", { value: false })
    expect((await explainFlag("newEditor", ada))[1]).toMatchObject({ source: "everyone", value: false })
    expect(await store.read(null, "newEditor")).toEqual({ rules: new Map([["newEditor", { value: false }]]), choices: new Map() })
  })

  it("says in flags.explain when the role of the user was not given", async () => {
    await install()
    await setFlagRule("newEditor", { value: true, roles: ["admin"] })
    const explain = flagsOperations.find(operation => operation.name === "flags.explain")!
    const print = async (input: object) => explain.cli?.format?.(await explain.run(input, {} as never)) ?? ""
    expect(await print({ flag: "newEditor", user: "grace" })).toContain("Role: not given")
    expect(await print({ flag: "newEditor", user: "grace", role: "admin" })).not.toContain("Role:")
    expect(await print({ flag: "newEditor" })).not.toContain("Role:")
  })

  it("excludes the bucket at the exact rollout boundary", async () => {
    await install()
    const user = { id: "user_6658" }
    expect(percentBucket("newEditor", user.id)).toBe(7)
    await setFlagRule("newEditor", { value: true, percent: 0.07 })
    expect((await useFlags({ user })).newEditor).toBe(false)
    await setFlagRule("newEditor", { value: true, percent: 0.08 })
    expect((await useFlags({ user })).newEditor).toBe(true)
  })

  it("lets a rule without conditions win over a user's own choice (a kill switch)", async () => {
    await install()
    expect((await setFlagChoice({ user: ada }, "newEditor", true))[0]).toBeUndefined()
    expect((await useFlags({ user: ada })).newEditor).toBe(true)
    await setFlagRule("newEditor", { value: false })
    expect((await useFlags({ user: ada })).newEditor).toBe(false)
    expect((await explainFlag("newEditor", ada))[1]?.source).toBe("everyone")
    await clearFlagRule("newEditor")
    expect((await useFlags({ user: ada })).newEditor).toBe(true)
  })

  it("counts a user's own choice when the flag has no stored rule, and before a rule with conditions", async () => {
    await install()
    await setFlagChoice({ user: ada }, "newEditor", true)
    expect((await useFlags({ user: ada })).newEditor).toBe(true)
    await setFlagRule("newEditor", { value: false, users: ["ada"] })
    expect((await useFlags({ user: ada })).newEditor).toBe(true)
    await setFlagChoice({ user: ada }, "newEditor", null)
    expect((await useFlags({ user: ada })).newEditor).toBe(false)
  })

  it("refuses a user's choice for a flag without userChoice, and stores nothing", async () => {
    const store = await install()
    const [error] = await setFlagChoice({ user: ada }, "internalTool", true)
    expect(error?.code).toBe("FLAGS_CHOICE_REFUSED")
    expect(error?.status).toBe(403)
    expect((await store.read("ada")).choices.size).toBe(0)
    expect((await setFlagChoice({ user: null }, "newEditor", true))[0]?.code).toBe("FLAGS_SIGNED_OUT")
    expect((await setFlagChoice({ user: ada }, "newEditor", "yes" as never))[0]?.code).toBe("FLAGS_CHOICE_INVALID")
    expect((await setFlagChoice({ user: ada }, "nope" as never, true))[0]?.code).toBe("FLAGS_UNKNOWN")
  })

  it("matches the conditions of a rule as OR, and gives anonymous visitors the default", async () => {
    await install()
    await setFlagRule("listLayout", { value: "grid", users: ["ada"], roles: ["admin"] })
    expect((await useFlags({ user: ada })).listLayout).toBe("grid")
    expect((await useFlags({ user: grace })).listLayout).toBe("grid")
    expect((await useFlags({ user: { id: "linus" } })).listLayout).toBe("list")
    expect((await useFlags({ user: null })).listLayout).toBe("list")
    expect((await useFlags({ user: grace })).fastImport).toBe(true)
  })

  it("treats a stored value that the flag does not have as absent", async () => {
    const store = await install()
    await store.setRule("listLayout", { value: "table" })
    await store.setChoice("newEditor", "ada", "on")
    const flags = await useFlags({ user: ada })
    expect(flags.listLayout).toBe("list")
    expect(flags.newEditor).toBe(false)
    expect((await setFlagRule("listLayout", { value: "table" }))[0]?.code).toBe("FLAGS_RULE_INVALID")
  })

  it("reads the Database one time per request", async () => {
    const store = await install({ ada })
    const request = new Request("https://app.test/", { headers: { "x-user": "ada" } })
    await useFlags(request)
    await useFlags(request)
    expect(store.reads).toBe(1)
  })

  it("invalidates request flag cache on setFlagChoice and reflects live kill-switch toggles immediately", async () => {
    const store = await install({ ada })
    const request = new Request("https://app.test/", { headers: { "x-user": "ada" } })
    expect((await useFlags(request)).newEditor).toBe(false)
    expect((await setFlagChoice(request, "newEditor", true))[0]).toBeUndefined()
    expect((await useFlags(request)).newEditor).toBe(true)
    expect(store.reads).toBe(2)

    await setFlagRule("newEditor", { value: false })
    expect((await useFlags(new Request("https://app.test/", { headers: { "x-user": "ada" } }))).newEditor).toBe(false)
    await setFlagRule("newEditor", { value: true })
    expect((await useFlags(new Request("https://app.test/", { headers: { "x-user": "ada" } }))).newEditor).toBe(true)
    await clearFlagRule("newEditor")
    expect((await useFlags(new Request("https://app.test/", { headers: { "x-user": "ada" } }))).newEditor).toBe(true)
  })

  it("evaluates large allowlists and multi-role rules accurately", async () => {
    await install()
    const allowlist = Array.from({ length: 500 }, (_, index) => `member_${index}`)
    await setFlagRule("listLayout", { value: "grid", users: allowlist, roles: ["ops", "admin"] })
    expect((await useFlags({ user: { id: "member_499" } })).listLayout).toBe("grid")
    expect((await useFlags({ user: { id: "outsider", role: "viewer, ops" } })).listLayout).toBe("grid")
    expect((await useFlags({ user: { id: "outsider", role: "viewer" } })).listLayout).toBe("list")
  })

  it("keeps one stored rule and one choice when writes to the same flag overlap", async () => {
    const store = await install()
    const layouts = ["list", "grid", "list", "grid", "grid", "list"] as const
    await Promise.all(layouts.map(value => setFlagRule("listLayout", { value })))
    await Promise.all([true, false, true, false].map(value => setFlagChoice({ user: ada }, "newEditor", value)))
    const rules = await store.listRules()
    expect(rules).toHaveLength(1)
    expect(layouts).toContain(Reflect.get(Object(rules[0]?.rule), "value"))
    const snapshot = await store.read("ada")
    expect(snapshot.choices.size).toBe(1)
    expect(typeof snapshot.choices.get("newEditor")).toBe("boolean")
  })

  it("removes a deleted user from the users of stored rules and keeps the rule for nobody else", async () => {
    const store = await install()
    await setFlagRule("newEditor", { value: true, users: ["ada"] })
    await setFlagRule("betaSearch", { value: true, users: ["ada", "grace"], roles: ["admin"] })
    await setFlagRule("listLayout", { value: "grid" })
    await store.deleteUser("ada")
    const rules = Object.fromEntries((await store.listRules()).map(row => [row.name, row.rule]))
    expect(rules).toEqual({ betaSearch: { value: true, users: ["grace"], roles: ["admin"] }, listLayout: { value: "grid" }, newEditor: { value: true, users: [] } })
    expect((await useFlags({ user: grace })).newEditor).toBe(false)
    expect((await useFlags({ user: grace })).betaSearch).toBe(true)
  })

  it("lists stale stored rules and removes a user's choices on deletion", async () => {
    const store = await install()
    await store.setRule("oldBanner", { value: true })
    await setFlagChoice({ user: ada }, "newEditor", true)
    const [, rows] = await listFlags()
    expect(rows?.find(row => row.name === "oldBanner")?.stale).toBe(true)
    expect(rows?.find(row => row.name === "newEditor")?.stale).toBe(false)
    const clear = flagsConsoleSection.view.actions?.find(action => action.operation === "flags.clear")
    const cleared = rows?.filter(row => Object.entries(clear?.when ?? {}).every(([path, values]) => values.includes(String(Reflect.get(row, path)))))
    expect(cleared?.map(row => row.name)).toEqual(["oldBanner"])
    await store.deleteUser("ada")
    expect((await useFlags({ user: ada })).newEditor).toBe(false)
  })
})

describe("deleting a user", () => {
  it("keeps a rule edit that lands while the user is removed from the rule", async () => {
    const client = createClient({ url: ":memory:" })
    await client.executeMultiple(`${flagsTables.join(";\n")};`)
    const direct = createDrizzleFlagsStore(drizzle({ client }))
    let raced = false
    const racing = new Proxy(client, {
      get(target, key) {
        if (key !== "execute") return Reflect.get(target, key)
        return async (statement: InStatement) => {
          const text = typeof statement === "string" ? statement : statement.sql
          if (!raced && text.startsWith("update")) {
            raced = true
            await direct.setRule("newEditor", { value: true, users: ["ada", "grace"] })
          }
          return await target.execute(statement)
        }
      },
    })
    await direct.setRule("newEditor", { value: true, users: ["ada"] })
    await createDrizzleFlagsStore(drizzle({ client: racing })).deleteUser("ada")
    expect(raced).toBe(true)
    expect((await direct.listRules())[0]?.rule).toEqual({ value: true, users: ["grace"] })
  })
})

describe("flags without a Database", () => {
  it("gives each flag its default and logs one error", async () => {
    const log = vi.fn()
    const broken: FlagsStore = { ...(await sqliteStore()), read: async () => { throw new Error("offline") } }
    installFlags({ definition, store: broken, log })
    expect(await useFlags({ user: grace })).toEqual({ newEditor: false, listLayout: "list", fastImport: true, internalTool: false, betaSearch: false })
    expect(log).toHaveBeenCalledTimes(1)
  })
})

describe("the flags route", () => {
  async function route() {
    installFlags({ definition, store: await sqliteStore(), readUser: async request => (request as Request).headers.get("x-user") === "ada" ? ada : null })
  }

  it("answers only public flags, never into a shared cache", async () => {
    await route()
    const response = await handleFlagsRequest(new Request("https://app.test/_vitehub/flags", { headers: { "x-user": "ada" } }))
    expect(response.headers.get("cache-control")).toBe("private, no-store")
    expect(await response.json()).toEqual({ flags: { newEditor: false, listLayout: "list" }, signedIn: true })
  })

  it("stores a choice only for a userChoice flag from the same origin", async () => {
    await route()
    const put = (name: string, origin = "https://app.test", headers: Record<string, string> = {}) => handleFlagsRequest(new Request(`http://app.test/_vitehub/flags/${name}`, {
      method: "PUT",
      headers: { "content-type": "application/json", "origin": origin, "x-forwarded-proto": "https", "x-user": "ada", ...headers },
      body: JSON.stringify({ value: true }),
    }))
    expect((await put("newEditor", "https://evil.test")).status).toBe(403)
    expect((await put("newEditor", "http://app.test")).status).toBe(403)
    expect((await put("newEditor", "https://app.test", { "sec-fetch-site": "cross-site" })).status).toBe(403)
    expect((await put("%")).status).toBe(400)
    const response = await put("newEditor")
    expect(response.status).toBe(200)
    expect((await response.json()).flags.newEditor).toBe(true)
  })

  it("tells a browser nothing about the flags it cannot choose", async () => {
    await route()
    const put = (name: string, user = "ada") => handleFlagsRequest(new Request(`https://app.test/_vitehub/flags/${name}`, {
      method: "PUT",
      headers: { "content-type": "application/json", "x-user": user },
      body: JSON.stringify({ value: "secret" }),
    }))
    for (const name of ["internalTool", "nope"]) {
      const response = await put(name, "nobody")
      expect(response.status).toBe(401)
      expect((await response.json()).code).toBe("FLAGS_SIGNED_OUT")
    }
    const answers = await Promise.all(["internalTool", "nope", "listLayout", "betaSearch"].map(async (name) => {
      const response = await put(name)
      return { status: response.status, body: await response.json() }
    }))
    expect(answers[0]).toMatchObject({ status: 403, body: { code: "FLAGS_CHOICE_REFUSED" } })
    for (const answer of answers) expect(answer).toEqual(answers[0])
    expect(JSON.stringify(answers[0])).not.toMatch(/internalTool|true or false/)
  })
})

describe("flags when the Auth user read fails", () => {
  it("reads the flags of a visitor who is not signed in, logs once, and refuses a choice", async () => {
    const log = vi.fn()
    const store = counted(await sqliteStore())
    installFlags({ definition, store, log, readUser: async () => {
      throw new Error("session store down")
    } })
    const request = new Request("https://app.test/")
    expect((await useFlags(request)).newEditor).toBe(false)
    expect((await readPublicFlags(request)).signedIn).toBe(false)
    expect(log).toHaveBeenCalledOnce()
    const [error] = await setFlagChoice(request, "newEditor", true)
    expect(error?.code).toBe("FLAGS_USER_FAILED")
    expect(error?.status).not.toBe(401)
    expect(error?.cause).toMatchObject({ message: "session store down" })
    expect((await store.read("ada")).choices.size).toBe(0)
    const response = await handleFlagsRequest(new Request("https://app.test/_vitehub/flags/newEditor", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ value: true }) }))
    expect(response.status).toBe(503)
    expect(await response.text()).not.toMatch(/session store down/)
  })
})

describe("readPublicFlags", () => {
  it("skips the Database when no flag is public", async () => {
    const store = counted(await sqliteStore())
    installFlags({ definition: defineFlags({ internalTool: { default: false } }), store, readUser: async () => ada })
    expect(await readPublicFlags(new Request("https://app.test/"))).toEqual({ flags: {}, signedIn: true })
    expect(store.reads).toBe(0)
  })
})

function pendingResponse() {
  let resolve!: (response: Response) => void
  let reject!: (error: Error) => void
  const promise = new Promise<Response>((accept, fail) => {
    resolve = accept
    reject = fail
  })
  return { promise, resolve, reject }
}

describe("createFlagsState", () => {
  it("keeps the answer of the latest request when an older one answers last", async () => {
    const answers: Array<(flags: Record<string, boolean>) => void> = []
    const fetch = () => new Promise<Response>(resolve => answers.push(flags => resolve(Response.json({ flags, signedIn: true }))))
    const state = createFlagsState({ url: "/_vitehub/flags", fetch })
    const refreshed = state.refresh()
    const chosen = state.choose("newEditor", true)
    answers[1]!({ newEditor: true })
    await chosen
    answers[0]!({ newEditor: false })
    await refreshed
    expect(state.values.newEditor).toBe(true)
  })

  it("discards the previous user's pending answer at sign-out, also when the new read fails", async () => {
    const answers: Array<(response: Response | Error) => void> = []
    const fetch = () => new Promise<Response>((resolve, reject) => answers.push(answer => answer instanceof Error ? reject(answer) : resolve(answer)))
    const state = createFlagsState({ url: "/_vitehub/flags", initial: { values: { newEditor: true }, personal: true }, fetch })
    const pending = state.refresh()
    const switched = state.switchUser()
    answers[1]!(new TypeError("Failed to fetch"))
    await expect(switched).rejects.toMatchObject({ code: "FLAGS_REQUEST_FAILED" })
    answers[0]!(Response.json({ flags: { newEditor: true }, signedIn: true }))
    await pending
    expect(state.values).toEqual({})
    expect(state.personal).toBe(false)
  })

  it("keeps both choices when the second PUT commits first", async () => {
    const answers: Array<{ init: RequestInit | undefined, resolve: (response: Response) => void }> = []
    const fetch = (_: string, init?: RequestInit) => new Promise<Response>(resolve => answers.push({ init, resolve }))
    const state = createFlagsState({ url: "/_vitehub/flags", fetch })
    const first = state.choose("newEditor", true)
    const second = state.choose("listLayout", "grid")
    answers[1]!.resolve(Response.json({ flags: { newEditor: false, listLayout: "grid" }, signedIn: true }))
    await second
    answers[0]!.resolve(Response.json({ flags: { newEditor: true, listLayout: "grid" }, signedIn: true }))
    await vi.waitFor(() => expect(answers).toHaveLength(3))
    expect(answers[2]!.init?.method).toBeUndefined()
    answers[2]!.resolve(Response.json({ flags: { newEditor: true, listLayout: "grid" }, signedIn: true }))
    expect(await first).toEqual([undefined, { flag: "newEditor", value: true }])
    expect(state.values).toEqual({ newEditor: true, listLayout: "grid" })
  })

  it("reconciles overlapping choices when the older snapshot arrives last in request order", async () => {
    const second = pendingResponse()
    const flags = { newEditor: true, listLayout: "grid" }
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ flags, signedIn: true }))
      .mockReturnValueOnce(second.promise)
      .mockResolvedValueOnce(Response.json({ flags, signedIn: true }))
    const state = createFlagsState({ url: "/_vitehub/flags", fetch })
    const first = state.choose("newEditor", true)
    const last = state.choose("listLayout", "grid")
    await first
    second.resolve(Response.json({ flags: { newEditor: false, listLayout: "grid" }, signedIn: true }))
    await last
    expect(state.values).toEqual(flags)
  })

  it("returns a stored choice even when reconciliation fails", async () => {
    const pending = pendingResponse()
    const fetch = vi.fn().mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce(Response.json({ flags: {}, signedIn: true }))
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
    const state = createFlagsState({ url: "/_vitehub/flags", fetch })
    const choice = state.choose("newEditor", true)
    await state.refresh()
    const report = vi.spyOn(console, "error").mockImplementation(() => {})
    try {
      pending.resolve(Response.json({ flags: { newEditor: true }, signedIn: true }))
      expect(await choice).toEqual([undefined, { flag: "newEditor", value: true }])
      expect(report).toHaveBeenCalledWith(expect.objectContaining({ code: "FLAGS_REQUEST_FAILED" }))
    }
    finally {
      report.mockRestore()
    }
  })

  it("applies a refresh that answers after a refused choice", async () => {
    const answers: Array<() => void> = []
    const fetch = (_: string, init?: RequestInit) => new Promise<Response>(resolve => answers.push(() => resolve(init?.method === "PUT"
      ? Response.json({ code: "FLAGS_CHOICE_REFUSED", why: "No." }, { status: 403 })
      : Response.json({ flags: { newEditor: true }, signedIn: true }))))
    const state = createFlagsState({ url: "/_vitehub/flags", initial: { values: { newEditor: false }, personal: false }, fetch })
    const refreshed = state.refresh()
    const chosen = state.choose("internalTool", true)
    answers[1]!()
    expect((await chosen)[0]?.code).toBe("FLAGS_CHOICE_REFUSED")
    answers[0]!()
    await refreshed
    expect(state.values.newEditor).toBe(true)
  })

  it("returns FLAGS_REQUEST_FAILED with the cause when the flags route does not answer as Flags", async () => {
    const offline = new TypeError("Failed to fetch")
    const answers: Array<() => Promise<Response>> = [
      async () => { throw offline },
      async () => new Response("<html>Bad gateway</html>", { status: 502 }),
      async () => Response.json({ message: "nope" }, { status: 500 }),
    ]
    const state = createFlagsState({ url: "/_vitehub/flags", fetch: () => answers.shift()!() })
    const errors = [await state.choose("newEditor", true), await state.choose("newEditor", true), await state.choose("newEditor", true)].map(([error]) => error)
    for (const error of errors) expect(error?.code).toBe("FLAGS_REQUEST_FAILED")
    expect(errors[0]?.cause).toBe(offline)
    expect(errors[1]?.cause).toBeInstanceOf(Error)
    expect(errors[2]?.cause).toMatchObject({ message: expect.stringContaining("500") })
  })

  it("returns the error of the flags route as [error, data], with its code", async () => {
    const refusal = { code: "FLAGS_CHOICE_REFUSED", name: "FLAGS_CHOICE_REFUSED", why: "No.", fix: "Fix it.", docs: "https://vitehub.dev/docs/flags/diagnostics/flags_choice_refused" }
    const answers = [Response.json(refusal, { status: 403 }), Response.json({ flags: { newEditor: true }, signedIn: true })]
    const state = createFlagsState({ url: "/_vitehub/flags", fetch: async () => answers.shift()! })
    const [error, refused] = await state.choose("internalTool", true)
    expect(refused).toBeUndefined()
    expect(error).toMatchObject({ code: "FLAGS_CHOICE_REFUSED", why: "No.", status: 403 })
    expect(await state.choose("newEditor", true)).toEqual([undefined, { flag: "newEditor", value: true }])
    expect(state.values.newEditor).toBe(true)
  })
})

describe("flags in Vue without a provided state", () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.resetModules()
  })

  it("reads the flags route below the base path of the app", async () => {
    const fetch = vi.fn(async () => Response.json({ flags: { newEditor: true }, signedIn: true }))
    vi.stubGlobal("window", {})
    vi.stubGlobal("fetch", fetch)
    vi.stubGlobal("__VITEHUB_APP_BASE_URL__", "/portal/")
    vi.resetModules()
    const vue = await import("../src/vue.ts")
    vue.useFlags()
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled())
    expect(fetch).toHaveBeenCalledWith("/portal/_vitehub/flags", expect.anything())
  })

  it.each([true, false])("preserves a newer user read when an old refresh fails (already loaded: %s)", async (loaded) => {
    vi.stubGlobal("window", {})
    vi.resetModules()
    const vue = await import("../src/vue.ts")
    const old = pendingResponse()
    const next = pendingResponse()
    const fetch = vi.fn().mockReturnValueOnce(old.promise).mockReturnValueOnce(next.promise)
    const state = vue.createFlagsState({ url: "/_vitehub/flags", fetch })
    const refresh = vue.refreshFlags()
    const switched = state.switchUser()
    const answer = Response.json({ flags: { newEditor: true }, signedIn: true })
    if (loaded) {
      next.resolve(answer)
      await switched
    }
    old.reject(new TypeError("Failed to fetch"))
    await expect(refresh).rejects.toMatchObject({ code: "FLAGS_REQUEST_FAILED" })
    if (!loaded) next.resolve(answer)
    await switched
    expect(state.values).toEqual({ newEditor: true })
  })

  it("reads again when a choice commits after a failed refresh and a subsequent read", async () => {
    vi.stubGlobal("window", {})
    vi.resetModules()
    const vue = await import("../src/vue.ts")
    const pending = pendingResponse()
    const fetch = vi.fn().mockReturnValueOnce(pending.promise)
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(Response.json({ flags: { newEditor: false }, signedIn: true }))
      .mockResolvedValueOnce(Response.json({ flags: { newEditor: true }, signedIn: true }))
    const state = vue.createFlagsState({ url: "/_vitehub/flags", fetch })
    const choice = state.choose("newEditor", true)
    await expect(vue.refreshFlags()).rejects.toMatchObject({ code: "FLAGS_REQUEST_FAILED" })
    await state.refresh()
    pending.resolve(Response.json({ flags: { newEditor: true, stale: true }, signedIn: true }))
    await choice
    expect(state.values).toEqual({ newEditor: true })
  })

  it("drops the previous user's values when refreshFlags() fails after sign-out", async () => {
    const answers: Array<(response: Response | Error) => void> = []
    vi.stubGlobal("window", {})
    vi.stubGlobal("fetch", () => new Promise<Response>((resolve, reject) => answers.push(answer => answer instanceof Error ? reject(answer) : resolve(answer))))
    vi.resetModules()
    const vue = await import("../src/vue.ts")
    const flags = vue.useFlags()
    answers[0]!(Response.json({ flags: { newEditor: true }, signedIn: true }))
    await vi.waitFor(() => expect(flags).toEqual({ newEditor: true }))
    const refreshed = vue.refreshFlags()
    answers[1]!(new TypeError("Failed to fetch"))
    await expect(refreshed).rejects.toMatchObject({ code: "FLAGS_REQUEST_FAILED" })
    expect(vue.useFlags()).toEqual({})
  })

  it("does not apply an answer that started before a failed refreshFlags()", async () => {
    const answers: Array<(response: Response | Error) => void> = []
    vi.stubGlobal("window", {})
    vi.stubGlobal("fetch", () => new Promise<Response>((resolve, reject) => answers.push(answer => answer instanceof Error ? reject(answer) : resolve(answer))))
    vi.resetModules()
    const vue = await import("../src/vue.ts")
    const flags = vue.useFlags()
    const refreshed = vue.refreshFlags()
    answers[1]!(new TypeError("Failed to fetch"))
    await expect(refreshed).rejects.toMatchObject({ code: "FLAGS_REQUEST_FAILED" })
    answers[0]!(Response.json({ flags: { newEditor: true }, signedIn: true }))
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(flags).toEqual({})
  })
})

describe("defineFlags", () => {
  it("refuses a default that is not a value of the flag", () => {
    expect(() => defineFlags({ layout: { values: ["a", "b"], default: "c" as "a" } })).toThrow(/one of its values/)
    expect(() => defineFlags({ beta: { default: "yes" as never } })).toThrow(/true, false, or a function/)
    expect(() => defineFlags({ "new-editor": { default: false } })).toThrow(/JavaScript name/)
  })

  it("refuses a public or userChoice that is not a boolean, also with a function default", () => {
    expect(() => defineFlags({ beta: { default: false, public: true, userChoice: "false" as never } })).toThrow(/`userChoice` of the flag beta must be true or false/)
    expect(() => defineFlags({ beta: { default: () => false, public: "true" as never } })).toThrow(/`public` of the flag beta must be true or false/)
    expect(() => defineFlags({ beta: { default: false, public: true, userChoice: false } })).not.toThrow()
  })
})

describe("percent", () => {
  it("keeps each user in the same bucket, so 10 percent stays inside 20 percent", () => {
    const users = Array.from({ length: 2000 }, (_, index) => `user-${index}`)
    const inside = (percent: number) => new Set(users.filter(user => percentBucket("newEditor", user) < percent * 100))
    const ten = inside(10)
    const twenty = inside(20)
    for (const user of ten) expect(twenty.has(user)).toBe(true)
    expect(ten.size / users.length).toBeGreaterThan(0.07)
    expect(ten.size / users.length).toBeLessThan(0.13)
  })
})

describe("cached flag rules", () => {
  it("isolates explanations from subsequent evaluations", async () => {
    installFlags({ definition, store: await sqliteStore() })
    const rule = { value: true, users: [ada.id], roles: ["admin"] }
    await setFlagRule("newEditor", rule)
    const [, explanation] = await explainFlag("newEditor", ada)
    if (!explanation?.rule) throw new Error("Missing rule")
    explanation.rule.value = false
    Object.assign(explanation.rule.users!, ["other"])
    Object.assign(explanation.rule.roles!, ["other"])
    expect((await useFlags({ user: ada })).newEditor).toBe(true)
    expect((await explainFlag("newEditor", ada))[1]?.rule).toEqual(rule)
  })

  it("evicts the oldest entry after 256 other distinct rules", () => {
    const read = (index: number) => parseCachedFlagRuleJson(JSON.stringify({ value: true, users: [`lru_user_${index}`] }))
    const first = read(0)
    expect(read(0)).toBe(first)
    for (let index = 1; index <= 256; index += 1) read(index)
    const revisited = read(0)
    expect(revisited).not.toBe(first)
    expect(revisited.rule).toEqual(first.rule)
  })
})

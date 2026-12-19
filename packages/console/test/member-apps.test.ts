import { createHmac } from "node:crypto"
import { fileURLToPath } from "node:url"

import { createClient } from "@libsql/client"
import { betterAuth } from "better-auth"
import { drizzleAdapter } from "better-auth/adapters/drizzle"
import { organization } from "better-auth/plugins"
import { drizzle } from "drizzle-orm/libsql"
import { migrate } from "drizzle-orm/libsql/migrator"
import { authSqliteSchema } from "vite-hub/auth/schema"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { ConsoleDatabase } from "../src/projects.ts"
import { operationRpcRequest, operationRpcResponse } from "../../internal/test-utils/operation-rpc.ts"

const state = vi.hoisted(() => ({ db: undefined as unknown }))

vi.mock("vite-hub/database", () => ({ useDatabase: () => ({ db: state.db }) }))

const { createConsoleApiKey, verifyConsoleApiKey } = await import("../src/api-keys.ts")
const { readConsoleAccount } = await import("../src/accounts.ts")
const { createConsoleProjectStore, memberConsoleProject, moveConsoleProject } = await import("../src/projects.ts")
const { consoleCallerOf } = await import("../src/caller.ts")
const { siteMember } = await import("../src/site-access.ts")
const { consoleOperationMember } = await import("../server/console-operations/context.ts")
const { runConsoleOperation } = await import("../server/console-operations/index.ts")
const { callProjectOperation, createApiKeyFor } = await import("../server/utils/console.ts")

const secret = "c".repeat(64)
const origin = "https://console.test"
const request = new Request(origin)
const clients: ReturnType<typeof createClient>[] = []

beforeEach(() => vi.stubEnv("VITEHUB_CONSOLE_SECRET", secret))
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  clients.splice(0).forEach(client => client.close())
})

async function setup() {
  const client = createClient({ url: ":memory:" })
  clients.push(client)
  await client.execute("PRAGMA foreign_keys = ON")
  const db = drizzle({ client })
  await migrate(db, { migrationsFolder: fileURLToPath(new URL("../server/databases/default/migrations/", import.meta.url)) })
  state.db = db
  const now = Date.now()
  for (const [id, name] of [["u-ada", "Ada"], ["u-bob", "Bob"], ["u-cy", "Cy"]]) {
    await client.execute({ sql: "insert into user (id, name, email, email_verified, created_at, updated_at) values (?, ?, ?, 0, ?, ?)", args: [id!, name!, `${name!.toLowerCase()}@example.com`, now, now] })
  }
  for (const team of ["t-old", "t-new"]) {
    await client.execute({ sql: "insert into organization (id, name, slug, created_at) values (?, ?, ?, ?)", args: [team, team.toUpperCase(), team, now] })
  }
  for (const [id, team, user, role] of [["m1", "t-old", "u-ada", "owner"], ["m2", "t-old", "u-bob", "member"], ["m3", "t-old", "u-cy", "admin"], ["m4", "t-new", "u-ada", "owner"]]) {
    await client.execute({ sql: "insert into member (id, organization_id, user_id, role, created_at) values (?, ?, ?, ?, ?)", args: [id!, team!, user!, role!, now] })
  }
  const database = db as ConsoleDatabase
  const store = createConsoleProjectStore(database, secret, "t-old")
  const docs = (await store.create({ createdBy: "u-ada", label: "Docs", url: "https://docs.example.com" }))!
  const shop = (await store.create({ createdBy: "u-ada", label: "Shop", url: "https://shop.example.com" }))!
  const elsewhere = (await createConsoleProjectStore(database, secret, "t-new").create({ createdBy: "u-ada", url: "https://elsewhere.example.com" }))!
  const run = (name: string, input: Record<string, unknown>, userId = "u-ada") =>
    runConsoleOperation(name, { team: "t-old", ...input }, { identity: { user: { id: userId }, team: "t-old" }, request, surface: "cli" })
  const restrict = (id: string, projectIds: string[] | null) => run("members.update", { id, projectIds })
  const appIds = async (answer: Promise<unknown>) => ((await answer) as { apps: { id: string }[] }).apps.map(app => app.id).sort()
  const keyOf = async (userId: string, input: { projectIds?: string[], accountWide?: boolean } = {}) => {
    const { key } = (await createConsoleApiKey(database, { name: "CI", teamId: "t-old", userId, ...input }))!
    return async (name: string, payload: Record<string, unknown> = {}) =>
      runConsoleOperation(name, payload, { identity: { key: (await verifyConsoleApiKey(database, key))! }, request, surface: "cli" })
  }
  const rows = async (sql: string) => (await client.execute(sql)).rows
  return { client, database, docs, elsewhere, keyOf, restrict, rows, appIds, run, shop, store }
}

describe("members.update with projectIds", () => {
  it("limits a member to the listed apps in apps.list, apps.check, app operations, and whoami", async () => {
    const { appIds, docs, restrict, run, shop } = await setup()
    await expect(restrict("m2", [docs.id])).resolves.toMatchObject({ member: { id: "m2", projectIds: [docs.id], role: "member" } })
    expect(await appIds(run("apps.list", {}, "u-bob"))).toEqual([docs.id])
    await expect(run("apps.check", { id: shop.id }, "u-bob")).rejects.toMatchObject({ code: "CONSOLE_PROJECT_NOT_FOUND", status: 404 })
    const bob = await consoleOperationMember({ team: "t-old", user: { id: "u-bob" } })
    expect(bob.memberProjectIds).toEqual([docs.id])
    await expect(callProjectOperation(bob, shop.id, "project.get", {})).resolves.toBeUndefined()
    await expect(run("account.whoami", {}, "u-bob")).resolves.toMatchObject({ projectIds: [docs.id] })
    const { members } = await run("members.list", {}) as { members: { id: string, access: string, projectIds: string[] | null }[] }
    expect(Object.fromEntries(members.map(entry => [entry.id, entry.projectIds]))).toEqual({ m1: null, m2: [docs.id], m3: null })
    expect(Object.fromEntries(members.map(entry => [entry.id, entry.access]))).toEqual({ m1: "write", m2: "apps", m3: "write" })
  })

  it("shows no app for an empty list, and every app to read after null", async () => {
    const { appIds, docs, restrict, rows, run, shop } = await setup()
    await restrict("m2", [])
    expect(await appIds(run("apps.list", {}, "u-bob"))).toEqual([])
    await expect(restrict("m2", null)).resolves.toMatchObject({ member: { access: "read", projectIds: null } })
    expect(await rows("select * from console_member_apps")).toEqual([])
    expect(await appIds(run("apps.list", {}, "u-bob"))).toEqual([docs.id, shop.id].sort())
    await expect(run("account.whoami", {}, "u-bob")).resolves.toMatchObject({ readOnly: true })
  })

  it("does not limit owners and admins, refuses a list for them, and drops the list when a member becomes admin", async () => {
    const { appIds, client, docs, restrict, rows, run, shop } = await setup()
    const all = [docs.id, shop.id].sort()
    for (const memberId of ["m1", "m3"]) await client.execute({ sql: "insert into console_member_apps (member_id, project_ids) values (?, '[]')", args: [memberId] })
    expect(await appIds(run("apps.list", {}, "u-ada"))).toEqual(all)
    expect(await appIds(run("apps.list", {}, "u-cy"))).toEqual(all)
    await expect(run("account.whoami", {}, "u-cy")).resolves.toMatchObject({ projectIds: null })
    await expect(restrict("m3", [docs.id])).rejects.toMatchObject({ code: "CONSOLE_MEMBER_APPS_ROLE_INVALID", status: 400 })
    await expect(run("members.update", { id: "m2", projectIds: [docs.id], role: "admin" })).rejects.toMatchObject({ code: "CONSOLE_MEMBER_APPS_ROLE_INVALID", status: 400 })
    await restrict("m2", [docs.id])
    await expect(run("members.update", { id: "m2", role: "admin" })).resolves.toMatchObject({ member: { projectIds: null, role: "admin" } })
    expect(await rows("select member_id from console_member_apps where member_id = 'm2'")).toEqual([])
    await run("members.update", { id: "m2", role: "member" })
    expect(await appIds(run("apps.list", {}, "u-bob"))).toEqual(all)
    await expect(run("account.whoami", {}, "u-bob")).resolves.toMatchObject({ readOnly: true })
    await expect(run("members.update", { id: "m3", access: "write" })).rejects.toMatchObject({ code: "CONSOLE_MEMBER_APPS_ROLE_INVALID", status: 400 })
    await expect(run("members.update", { id: "m3", projectIds: [shop.id], role: "member" })).resolves.toMatchObject({ member: { projectIds: [shop.id], role: "member" } })
  })

  it("refuses unknown apps, apps of another team, an empty change, and a member who changes the list", async () => {
    const { docs, elsewhere, restrict, rows, run } = await setup()
    await expect(restrict("m2", ["missing"])).rejects.toMatchObject({ code: "CONSOLE_API_KEY_PROJECT_UNKNOWN", status: 400 })
    await expect(restrict("m2", [elsewhere.id])).rejects.toMatchObject({ code: "CONSOLE_API_KEY_PROJECT_UNKNOWN", status: 400 })
    await expect(run("members.update", { id: "m2" })).rejects.toMatchObject({ status: 400 })
    await expect(run("members.update", { id: "m2", projectIds: [docs.id] }, "u-bob")).rejects.toMatchObject({ code: "CONSOLE_MEMBER_FORBIDDEN", status: 403 })
    expect(await rows("select * from console_member_apps")).toEqual([])
  })
})

describe("API keys of a restricted member", () => {
  it("limits a team key and an account-wide key at use, also after the list shrinks", async () => {
    const { appIds, docs, keyOf, restrict, shop } = await setup()
    await restrict("m2", [docs.id, shop.id])
    const team = await keyOf("u-bob")
    const wide = await keyOf("u-bob", { accountWide: true })
    const named = await keyOf("u-bob", { projectIds: [shop.id] })
    expect(await appIds(team("apps.list"))).toEqual([docs.id, shop.id].sort())
    await restrict("m2", [docs.id])
    expect(await appIds(team("apps.list"))).toEqual([docs.id])
    expect(await appIds(wide("apps.list", { team: "t-old" }))).toEqual([docs.id])
    expect(await appIds(named("apps.list"))).toEqual([])
    await expect(team("apps.check", { id: shop.id })).rejects.toMatchObject({ code: "CONSOLE_PROJECT_NOT_FOUND", status: 404 })
    await expect(wide("account.whoami")).resolves.toMatchObject({ projectIds: [docs.id] })
    await expect(named("account.whoami")).resolves.toMatchObject({ projectIds: [] })
  })

  it("refuses to make a key for an app outside the member's list", async () => {
    const { docs, restrict, shop } = await setup()
    await restrict("m2", [docs.id])
    const refused = await createApiKeyFor("u-bob", "t-old", { name: "CI", projectIds: [shop.id] })
    expect(refused.status).toBe(400)
    await expect(refused.json()).resolves.toMatchObject({ code: "CONSOLE_API_KEY_PROJECT_UNKNOWN" })
    expect((await createApiKeyFor("u-bob", "t-old", { name: "CI", projectIds: [docs.id] })).status).toBe(201)
  })
})

describe("account reads and site access of a restricted member", () => {
  it("follow the list in readConsoleAccount, memberConsoleProject, and siteMember", async () => {
    const { database, docs, restrict, shop } = await setup()
    await restrict("m2", [docs.id])
    expect((await readConsoleAccount(database, { id: "u-bob" }, "t-old")).projects.map(project => project.id)).toEqual([docs.id])
    expect((await readConsoleAccount(database, { id: "u-ada" }, "t-old")).projects).toHaveLength(2)
    await expect(memberConsoleProject(database, "u-bob", shop.id)).resolves.toBeUndefined()
    await expect(memberConsoleProject(database, "u-bob", docs.id)).resolves.toMatchObject({ id: docs.id })
    await expect(memberConsoleProject(database, "u-ada", shop.id)).resolves.toMatchObject({ id: shop.id })
    await expect(siteMember(database, shop, "u-bob")).resolves.toBeUndefined()
    await expect(siteMember(database, docs, "u-bob")).resolves.toMatchObject({ id: "u-bob" })
    await expect(siteMember(database, shop, "u-ada")).resolves.toMatchObject({ id: "u-ada" })
  })
})

describe("cleanup of member app lists", () => {
  it("deletes the list when the member leaves the team", async () => {
    const { docs, restrict, rows, run } = await setup()
    await restrict("m2", [docs.id])
    await run("members.remove", { confirm: true, id: "m2" })
    expect(await rows("select * from console_member_apps")).toEqual([])
  })

  it("deletes the list when the member leaves the team on their own", async () => {
    const { docs, restrict, rows, run } = await setup()
    await restrict("m2", [docs.id])
    await run("teams.leave", { confirm: true }, "u-bob")
    expect(await rows("select * from console_member_apps")).toEqual([])
  })

  it.each(["leave", "remove-member"] as const)("does not carry restrictions across browser %s and invitation acceptance", async (path) => {
    const { appIds, database, docs, restrict, rows, run, shop } = await setup()
    await restrict("m2", [])
    expect(await appIds(run("apps.list", {}, "u-bob"))).toEqual([])

    const auth = betterAuth({ baseURL: origin, secret, logger: { disabled: true }, database: drizzleAdapter(database, { provider: "sqlite", schema: authSqliteSchema }), plugins: [organization()] })
    const context = await auth.$context
    const post = async (endpoint: string, userId: string, body: Record<string, unknown>) => {
      const { token } = await context.internalAdapter.createSession(userId)
      const signature = createHmac("sha256", secret).update(token).digest("base64")
      const cookie = `__Secure-better-auth.session_token=${encodeURIComponent(`${token}.${signature}`)}`
      const response = await auth.handler(new Request(`${origin}/api/auth/organization/${endpoint}`, {
        method: "POST", headers: { cookie, origin, "content-type": "application/json" }, body: JSON.stringify(body),
      }))
      const result: unknown = await response.json()
      expect(response.status, JSON.stringify(result)).toBe(200)
    }
    if (path === "leave") await post(path, "u-bob", { organizationId: "t-old" })
    else await post(path, "u-ada", { organizationId: "t-old", memberIdOrEmail: "m2" })
    const { invitation } = await run("invitations.create", { email: "bob@example.com", role: "member" }) as { invitation: { id: string } }
    await post("accept-invitation", "u-bob", { invitationId: invitation.id })

    expect(await appIds(run("apps.list", {}, "u-bob"))).toEqual([docs.id, shop.id].sort())
    expect(await rows("select * from console_member_apps")).toEqual([])
  })

  it("keeps an app in Trash in the lists, takes an app that is deleted forever out of them, and keeps a list that becomes empty", async () => {
    const { docs, restrict, rows, shop, store } = await setup()
    await restrict("m2", [docs.id, shop.id])
    await store.archive(shop.id, "u-ada")
    expect(await rows("select project_ids from console_member_apps")).toMatchObject([{ project_ids: JSON.stringify([docs.id, shop.id]) }])
    await store.purge(shop.id)
    expect(await rows("select project_ids from console_member_apps")).toMatchObject([{ project_ids: JSON.stringify([docs.id]) }])
    await store.archive(docs.id, "u-ada")
    await store.purge(docs.id)
    expect(await rows("select project_ids from console_member_apps")).toMatchObject([{ project_ids: "[]" }])
  })
})

describe("members.update with projectSections", () => {
  const limit = async (projectIds: string[] | null | undefined, projectSections: Record<string, string[]> | undefined, run: (name: string, input: Record<string, unknown>) => Promise<unknown>) =>
    (await run("members.update", { id: "m2", projectIds, projectSections }) as { member: { projectIds: string[] | null, projectSections?: Record<string, string[]> } }).member

  it("stores the sections, lists them, and signs them into calls to that app only", async () => {
    const { database, docs, keyOf, run, shop } = await setup()
    const updated = await limit([docs.id, shop.id], { [docs.id]: ["comments:read", "site", "site"] }, run)
    expect(updated).toMatchObject({ projectIds: [docs.id, shop.id], projectSections: { [docs.id]: ["comments:read", "site"] } })
    const { members } = await run("members.list", {}) as { members: { id: string, projectSections?: Record<string, string[]> }[] }
    expect(members.find(entry => entry.id === "m2")?.projectSections).toEqual({ [docs.id]: ["comments:read", "site"] })
    expect(members.find(entry => entry.id === "m1")).not.toHaveProperty("projectSections")

    const bob = await consoleOperationMember({ team: "t-old", user: { id: "u-bob" } })
    expect(bob.projectSections).toEqual({ [docs.id]: ["comments:read", "site"] })
    expect(consoleCallerOf(bob, {}, docs.id)).toMatchObject({ sections: ["comments:read", "site"], via: "console" })
    expect(consoleCallerOf(bob, {}, shop.id)).not.toHaveProperty("sections")
    expect(consoleCallerOf(bob)).not.toHaveProperty("sections")
    await expect(run("account.whoami", {}, "u-bob")).resolves.toMatchObject({ projectSections: { [docs.id]: ["comments:read", "site"] } })

    const wide = await keyOf("u-bob", { accountWide: true })
    const named = await keyOf("u-bob", { projectIds: [shop.id] })
    await expect(wide("account.whoami", { team: "t-old" })).resolves.toMatchObject({ projectSections: { [docs.id]: ["comments:read", "site"] } })
    expect(await named("account.whoami")).not.toHaveProperty("projectSections")
    const { key } = (await createConsoleApiKey(database, { accountWide: true, name: "CLI", teamId: "t-old", userId: "u-bob" }))!
    const keyCaller = await consoleOperationMember({ key: (await verifyConsoleApiKey(database, key))! }, "t-old")
    expect(consoleCallerOf(keyCaller, {}, docs.id)).toMatchObject({ sections: ["comments:read", "site"] })
  })

  it("keeps the sections of apps that stay when projectIds changes, drops the others, and clears them with an empty object", async () => {
    const { docs, rows, run, shop } = await setup()
    await limit([docs.id, shop.id], { [docs.id]: ["site"], [shop.id]: ["comments:read"] }, run)
    expect(await limit([docs.id], undefined, run)).toMatchObject({ projectIds: [docs.id], projectSections: { [docs.id]: ["site"] } })
    expect(await limit(undefined, { [docs.id]: ["comments"] }, run)).toMatchObject({ projectIds: [docs.id], projectSections: { [docs.id]: ["comments"] } })
    expect(await limit(undefined, {}, run)).not.toHaveProperty("projectSections")
    expect(await rows("select project_ids, project_sections from console_member_apps")).toMatchObject([{ project_ids: JSON.stringify([docs.id]), project_sections: null }])
    await limit([docs.id], { [docs.id]: ["site"] }, run)
    expect(await limit(null, undefined, run)).toMatchObject({ projectIds: null })
    expect(await rows("select * from console_member_apps")).toEqual([])
  })

  it("refuses sections outside projectIds, for owners and admins, and outside the signed bounds", async () => {
    const { docs, rows, run, shop } = await setup()
    await expect(limit(undefined, { [docs.id]: ["site"] }, run)).rejects.toMatchObject({ code: "CONSOLE_MEMBER_SECTIONS_APP_INVALID", status: 400 })
    await expect(limit([docs.id], { [shop.id]: ["site"] }, run)).rejects.toMatchObject({ code: "CONSOLE_MEMBER_SECTIONS_APP_INVALID", status: 400 })
    await expect(run("members.update", { id: "m3", projectSections: { [docs.id]: ["site"] } })).rejects.toMatchObject({ code: "CONSOLE_MEMBER_SECTIONS_ROLE_INVALID", status: 400 })
    for (const sections of [[], ["Comments"], ["comments:write"], Array.from({ length: 65 }, (_, index) => `s${index}`)]) {
      await expect(limit([docs.id], { [docs.id]: sections }, run), JSON.stringify(sections)).rejects.toMatchObject({ status: 400 })
    }
    await expect(run("members.update", { id: "m2", projectIds: [docs.id], projectSections: { [docs.id]: ["site"] } }, "u-bob")).rejects.toMatchObject({ code: "CONSOLE_MEMBER_FORBIDDEN", status: 403 })
    expect(await rows("select * from console_member_apps")).toEqual([])
  })

  it("drops the sections when the member becomes an admin, and when an app is deleted forever or moved", async () => {
    const { database, docs, rows, run, shop, store } = await setup()
    await limit([docs.id, shop.id], { [docs.id]: ["site"], [shop.id]: ["comments:read"] }, run)
    await store.archive(shop.id, "u-ada")
    await store.purge(shop.id)
    expect(await rows("select project_sections from console_member_apps")).toMatchObject([{ project_sections: JSON.stringify({ [docs.id]: ["site"] }) }])
    await moveConsoleProject(database, docs.id, "t-old", "t-new")
    expect(await rows("select project_ids, project_sections from console_member_apps")).toMatchObject([{ project_ids: "[]", project_sections: null }])

    const other = (await store.create({ createdBy: "u-ada", url: "https://other.example.com" }))!
    await limit([other.id], { [other.id]: ["site"] }, run)
    await expect(run("members.update", { id: "m2", role: "admin" })).resolves.toMatchObject({ member: { projectIds: null, role: "admin" } })
    expect(await rows("select * from console_member_apps")).toEqual([])
    await run("members.update", { id: "m2", role: "member" })
    expect((await consoleOperationMember({ team: "t-old", user: { id: "u-bob" } })).projectSections).toBeNull()
  })
})

describe("Console-owned paths of a member with section limits", () => {
  const denied = { ok: false, status: 403, error: { code: "CONSOLE_ACCESS_DENIED" } }

  it("runs the Hosted Comments of a site only for a member whose sections include comments, and only reads with comments:read", async () => {
    const { docs, run, store } = await setup()
    const blog = (await store.registerSite({ createdBy: "u-ada", label: "Blog", url: "https://blog.example.com" }))!
    const bobWith = async (sections: string[]) => {
      await run("members.update", { id: "m2", projectIds: [docs.id, blog.id], projectSections: { [blog.id]: sections } })
      return consoleOperationMember({ team: "t-old", user: { id: "u-bob" } })
    }
    const reply = { threadId: "missing", body: "Hi" }

    const outsider = await bobWith(["site"])
    for (const operation of ["project.get", "comments.threads"]) await expect(callProjectOperation(outsider, blog.id, operation, {})).resolves.toMatchObject(denied)
    await expect(run("access.comments-list", { id: blog.id }, "u-bob")).rejects.toMatchObject({ code: "CONSOLE_SITE_FORBIDDEN", status: 403 })

    const reader = await bobWith(["comments", "comments:read"])
    await expect(callProjectOperation(reader, blog.id, "project.get", {}, { surface: "mcp" })).resolves.toMatchObject({
      ok: true,
      value: { operations: ["comments.threads", "comments.get"], reference: [{ name: "comments.threads" }, { name: "comments.get" }] },
    })
    await expect(callProjectOperation(reader, blog.id, "comments.threads", {})).resolves.toMatchObject({ ok: true })
    await expect(callProjectOperation(reader, blog.id, "comments.reply", reply)).resolves.toMatchObject({ ok: false, status: 403, error: { code: "WHOCALLS_READ_ONLY" } })
    await expect(run("access.comments-list", { id: blog.id }, "u-bob")).resolves.toMatchObject({ invites: [] })

    const writer = await bobWith(["comments"])
    await expect(callProjectOperation(writer, blog.id, "comments.reply", reply)).resolves.toMatchObject({ ok: false, status: 404 })
    const owner = await consoleOperationMember({ team: "t-old", user: { id: "u-ada" } })
    await expect(callProjectOperation(owner, blog.id, "comments.reply", reply)).resolves.toMatchObject({ ok: false, status: 404 })
    await expect(callProjectOperation(owner, blog.id, "project.get", {})).resolves.toMatchObject({ value: { operations: ["comments.threads", "comments.get", "comments.reply", "comments.resolve", "comments.reopen"] } })
  })

  it("reports Console Env for an app without Server Env, and lists names only with an Env grant", async () => {
    vi.stubEnv("VITEHUB_CONSOLE_ENV_VALUES", "1")
    vi.stubEnv("VITEHUB_CONSOLE_ENV_KEY", "e".repeat(64))
    const { docs, run, shop } = await setup()
    vi.stubGlobal("fetch", async (target: Request | string | URL) => operationRpcResponse(target, { ok: true, output: { sections: ["comments"] } }))
    await expect(run("apps.check", { id: shop.id })).resolves.toMatchObject({ linked: true, consoleEnvValues: true, answer: { sections: ["comments"] } })
    await run("app-env.set", { id: shop.id, name: "API_TOKEN", value: "test-value" })
    await run("members.update", { id: "m2", projectIds: [docs.id, shop.id], projectSections: { [docs.id]: ["site"], [shop.id]: ["comments:read", "env:read"] } })
    await expect(run("app-env.list", { id: docs.id, stage: "production" }, "u-bob")).rejects.toMatchObject({ code: "CONSOLE_ENV_FORBIDDEN", status: 403 })
    await expect(run("app-env.list", { id: shop.id, stage: "production" }, "u-bob")).resolves.toMatchObject({ canReveal: false, variables: [{ name: "API_TOKEN" }] })
  })
})

describe("the default access of a member", () => {
  function stubApp() {
    const callers: Record<string, unknown>[] = []
    vi.stubGlobal("fetch", async (target: Request | string | URL, init?: RequestInit) => {
      const body = new TextDecoder().decode(init?.body as ArrayBuffer)
      const { operation } = operationRpcRequest(target, body)
      callers.push(JSON.parse(Buffer.from(new Headers(init?.headers).get("x-vitehub-caller") ?? "", "base64url").toString()))
      return operationRpcResponse(target, { ok: true, output: operation === "site.access" ? { write: true, roles: [{ id: "comments-write", label: "Comment" }] } : { reference: [] } })
    })
    return callers
  }
  const invite = { id: "", name: "Guest", grants: ["comments-write"], expiresInDays: 7 }

  it("reads every app and every section without a row, signs readOnly, and refuses Console-side writes", async () => {
    const { appIds, database, docs, rows, run, shop } = await setup()
    const callers = stubApp()
    expect(await rows("select * from console_member_apps")).toEqual([])
    expect(await appIds(run("apps.list", {}, "u-bob"))).toEqual([docs.id, shop.id].sort())
    await expect(run("account.whoami", {}, "u-bob")).resolves.toMatchObject({ projectIds: null, readOnly: true })
    const account = await readConsoleAccount(database, { id: "u-bob" }, "t-old")
    expect(account).toMatchObject({ readOnly: true })
    expect(account.projects.every(project => !("memberSections" in project))).toBe(true)
    const { members } = await run("members.list", {}) as { members: { id: string, access: string }[] }
    expect(members.find(entry => entry.id === "m2")).toMatchObject({ access: "read", projectIds: null })

    const bob = await consoleOperationMember({ team: "t-old", user: { id: "u-bob" } })
    expect(consoleCallerOf(bob, {}, docs.id)).toMatchObject({ readOnly: true, via: "console" })
    expect(consoleCallerOf(bob, {}, docs.id)).not.toHaveProperty("sections")
    await expect(callProjectOperation(bob, docs.id, "project.get", {})).resolves.toMatchObject({ ok: true })
    expect(callers.at(-1)).toMatchObject({ readOnly: true })

    await expect(run("access.site-list", { id: docs.id }, "u-bob")).resolves.toMatchObject({ invites: [] })
    await expect(run("access.site-invite", { ...invite, id: docs.id }, "u-bob")).rejects.toMatchObject({ code: "CONSOLE_SITE_FORBIDDEN", status: 403 })
    await expect(run("access.site-phone-link", { id: docs.id }, "u-bob")).rejects.toMatchObject({ code: "CONSOLE_SITE_FORBIDDEN", status: 403 })

    const { key } = (await createConsoleApiKey(database, { accountWide: true, name: "CLI", teamId: "t-old", userId: "u-bob" }))!
    const keyCaller = await consoleOperationMember({ key: (await verifyConsoleApiKey(database, key))! }, "t-old")
    expect(consoleCallerOf(keyCaller, {}, docs.id)).toMatchObject({ readOnly: true })
  })

  it("keeps every write for owners, admins, and a person alone in their team", async () => {
    const { docs, elsewhere, run } = await setup()
    for (const [team, userId, projectId] of [["t-old", "u-ada", docs.id], ["t-old", "u-cy", docs.id], ["t-new", "u-ada", elsewhere.id]] as const) {
      const caller = await consoleOperationMember({ team, user: { id: userId } })
      expect(caller.readOnly, `${userId} in ${team}`).toBe(false)
      expect(consoleCallerOf(caller, {}, projectId)).not.toHaveProperty("readOnly")
    }
    expect(await run("account.whoami", {}, "u-cy")).not.toHaveProperty("readOnly")
  })

  it("gives write access to every app, also an app linked later, without a list", async () => {
    const { appIds, database, docs, rows, run, shop, store } = await setup()
    const callers = stubApp()
    await expect(run("members.update", { id: "m2", access: "write" })).resolves.toMatchObject({ member: { access: "write", projectIds: null, role: "member" } })
    expect(await rows("select project_ids, project_sections, write_every_app from console_member_apps")).toMatchObject([{ project_ids: "[]", project_sections: null, write_every_app: 1 }])
    const later = (await store.create({ createdBy: "u-ada", label: "Later", url: "https://later.example.com" }))!
    expect(await appIds(run("apps.list", {}, "u-bob"))).toEqual([docs.id, later.id, shop.id].sort())
    expect(await run("account.whoami", {}, "u-bob")).not.toHaveProperty("readOnly")
    const bob = await consoleOperationMember({ team: "t-old", user: { id: "u-bob" } })
    await expect(callProjectOperation(bob, later.id, "project.get", {})).resolves.toMatchObject({ ok: true })
    expect(callers.at(-1)).not.toHaveProperty("readOnly")
    await expect(siteMember(database, later, "u-bob")).resolves.toMatchObject({ id: "u-bob" })
    await expect(run("access.site-phone-link", { id: docs.id }, "u-bob")).resolves.toMatchObject({ url: expect.stringContaining("/go/") })

    await store.archive(later.id, "u-ada")
    await store.purge(later.id)
    expect(await rows("select write_every_app from console_member_apps")).toMatchObject([{ write_every_app: 1 }])
    await expect(run("members.update", { id: "m2", access: "write", projectIds: [docs.id] })).rejects.toMatchObject({ code: "CONSOLE_MEMBER_ACCESS_INVALID", status: 400 })
    await expect(run("members.update", { id: "m2", access: "write", projectSections: { [docs.id]: ["site"] } })).rejects.toMatchObject({ code: "CONSOLE_MEMBER_SECTIONS_APP_INVALID", status: 400 })
    await expect(run("members.update", { id: "m2", projectSections: {} })).resolves.toMatchObject({ member: { access: "write" } })
    await expect(run("members.update", { id: "m2", access: "read" })).resolves.toMatchObject({ member: { access: "read" } })
    expect(await rows("select * from console_member_apps")).toEqual([])
  })

  it("keeps a list row as it was: listed apps, their section limits, and no other app", async () => {
    const { client, docs, rows, run, shop } = await setup()
    await client.execute({ sql: "insert into console_member_apps (member_id, project_ids, project_sections) values ('m2', ?, ?)", args: [JSON.stringify([docs.id]), JSON.stringify({ [docs.id]: ["comments:read"] })] })
    expect(await rows("select write_every_app from console_member_apps")).toMatchObject([{ write_every_app: null }])
    const bob = await consoleOperationMember({ team: "t-old", user: { id: "u-bob" } })
    expect(bob).toMatchObject({ memberProjectIds: [docs.id], projectSections: { [docs.id]: ["comments:read"] }, readOnly: false })
    expect(consoleCallerOf(bob, {}, docs.id)).toEqual(expect.objectContaining({ sections: ["comments:read"] }))
    expect(consoleCallerOf(bob, {}, docs.id)).not.toHaveProperty("readOnly")
    await expect(run("apps.check", { id: shop.id }, "u-bob")).rejects.toMatchObject({ code: "CONSOLE_PROJECT_NOT_FOUND", status: 404 })
  })

  it("keeps a list that a Console without write_every_app wrote over a write row", async () => {
    const { appIds, client, docs, run, shop } = await setup()
    await run("members.update", { id: "m2", access: "write" })
    await client.execute({ sql: "update console_member_apps set project_ids = ? where member_id = 'm2'", args: [JSON.stringify([docs.id])] })
    expect(await appIds(run("apps.list", {}, "u-bob"))).toEqual([docs.id])
    await expect(consoleOperationMember({ team: "t-old", user: { id: "u-bob" } })).resolves.toMatchObject({ memberProjectIds: [docs.id], readOnly: false })
    await expect(run("apps.check", { id: shop.id }, "u-bob")).rejects.toMatchObject({ code: "CONSOLE_PROJECT_NOT_FOUND", status: 404 })
  })

  it("invites with read access by default, and carries write access through acceptance", async () => {
    const { rows, run } = await setup()
    await run("members.remove", { confirm: true, id: "m2" })
    const read = await run("invitations.create", { email: "bob@example.com", role: "member" }) as { invitation: { id: string } }
    expect(read).toMatchObject({ invitation: { access: "read", projectIds: null } })
    expect(await rows("select * from console_invitation_apps")).toEqual([])
    const write = await run("invitations.create", { email: "bob@example.com", role: "member", access: "write" }) as { invitation: { id: string } }
    expect(write).toMatchObject({ created: false, invitation: { access: "write", id: read.invitation.id, projectIds: null } })
    expect(await rows("select project_ids, write_every_app from console_invitation_apps")).toMatchObject([{ project_ids: "[]", write_every_app: 1 }])
    await expect(run("invitations.create", { email: "dan@example.com", role: "admin", access: "write" })).rejects.toMatchObject({ code: "CONSOLE_MEMBER_APPS_ROLE_INVALID", status: 400 })
    await expect(run("invitations.accept", { id: read.invitation.id }, "u-bob")).resolves.toMatchObject({ invitation: { access: "write" }, member: { access: "write", projectIds: null, userId: "u-bob" } })
    expect(await rows("select project_ids, write_every_app from console_member_apps")).toMatchObject([{ project_ids: "[]", write_every_app: 1 }])
    expect(await run("account.whoami", {}, "u-bob")).not.toHaveProperty("readOnly")
  })
})

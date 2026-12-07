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

const state = vi.hoisted(() => ({ db: undefined as unknown }))

vi.mock("vite-hub/database", () => ({ useDatabase: () => ({ db: state.db }) }))

const { createConsoleApiKey, verifyConsoleApiKey } = await import("../src/api-keys.ts")
const { readConsoleAccount } = await import("../src/accounts.ts")
const { createConsoleProjectStore, memberConsoleProject } = await import("../src/projects.ts")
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
    const { members } = await run("members.list", {}) as { members: { id: string, projectIds: string[] | null }[] }
    expect(Object.fromEntries(members.map(entry => [entry.id, entry.projectIds]))).toEqual({ m1: null, m2: [docs.id], m3: null })
  })

  it("shows no app for an empty list, and every app again after null", async () => {
    const { appIds, docs, restrict, rows, run, shop } = await setup()
    await restrict("m2", [])
    expect(await appIds(run("apps.list", {}, "u-bob"))).toEqual([])
    await expect(restrict("m2", null)).resolves.toMatchObject({ member: { projectIds: null } })
    expect(await rows("select * from console_member_apps")).toEqual([])
    expect(await appIds(run("apps.list", {}, "u-bob"))).toEqual([docs.id, shop.id].sort())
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

  it("takes an unlinked app out of the lists and keeps a list that becomes empty", async () => {
    const { docs, restrict, rows, shop, store } = await setup()
    await restrict("m2", [docs.id, shop.id])
    await store.remove(shop.id)
    expect(await rows("select project_ids from console_member_apps")).toMatchObject([{ project_ids: JSON.stringify([docs.id]) }])
    await store.remove(docs.id)
    expect(await rows("select project_ids from console_member_apps")).toMatchObject([{ project_ids: "[]" }])
  })
})

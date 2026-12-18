import { fileURLToPath } from "node:url"

import { createClient } from "@libsql/client"
import { drizzle } from "drizzle-orm/libsql"
import { migrate } from "drizzle-orm/libsql/migrator"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { ConsoleDatabase } from "../src/projects.ts"

const state = vi.hoisted(() => ({ db: undefined as unknown, checkAuthMember: vi.fn() }))

vi.mock("vite-hub/database", () => ({ useDatabase: () => ({ db: state.db }) }))
vi.mock("vite-hub/auth/server", () => ({
  checkAuthMember: state.checkAuthMember,
  withAnonymousAuthorization: () => async () => new Response(null, { status: 401 }),
  withAuthorization: (_required: boolean, handler: (request: Request, authorization: unknown) => Promise<Response>) => async (request: Request) => {
    const user = request.headers.get("x-test-user")
    if (!user) return Response.json({ message: "Unauthorized." }, { status: 401 })
    return handler(request, { session: { activeOrganizationId: request.headers.get("x-test-team") ?? "" }, user: { email: `${user}@example.com`, id: user, name: user } })
  },
}))

const { createConsoleApiKey } = await import("../src/api-keys.ts")
const { createConsoleProjectStore } = await import("../src/projects.ts")
const { default: runOperation } = await import("../server/api/operations/[name].post.ts")
const { default: projectTeam } = await import("../server/api/project-team.get.ts")
const { default: readAccount } = await import("../server/api/account.get.ts")

const consoleSecret = "c".repeat(64)
const clients: ReturnType<typeof createClient>[] = []

beforeEach(() => {
  vi.stubEnv("VITEHUB_CONSOLE_SECRET", consoleSecret)
  vi.stubEnv("VITEHUB_MEMBERS", undefined)
  state.checkAuthMember.mockReset().mockResolvedValue([undefined, undefined])
})
afterEach(() => {
  vi.unstubAllEnvs()
  clients.splice(0).forEach(client => client.close())
})

const roles = ["owner", "admin", "member"] as const

async function setup() {
  const client = createClient({ url: ":memory:" })
  clients.push(client)
  await client.execute("PRAGMA foreign_keys = ON")
  const db = drizzle({ client })
  await migrate(db, { migrationsFolder: fileURLToPath(new URL("../server/databases/default/migrations/", import.meta.url)) })
  state.db = db
  const now = Date.now()
  for (const id of ["u-owner", "u-owner2", "u-admin", "u-member", "u-outside"]) {
    await client.execute({ sql: "insert into user (id, name, email, email_verified, created_at, updated_at) values (?, ?, ?, 0, ?, ?)", args: [id, id, `${id}@example.com`, now, now] })
  }
  await client.execute({ sql: "insert into organization (id, name, slug, created_at) values ('t1', 'Acme', 'acme', ?), ('t2', 'Beta', 'beta', ?)", args: [now, now] })
  for (const [id, team, user, role] of [["m1", "t1", "u-owner", "owner"], ["m2", "t1", "u-admin", "admin"], ["m3", "t1", "u-member", "member"], ["m4", "t2", "u-owner", "member"], ["m5", "t2", "u-owner2", "owner"]]) {
    await client.execute({ sql: "insert into member (id, organization_id, user_id, role, created_at) values (?, ?, ?, ?, ?)", args: [id!, team!, user!, role!, now] })
  }
  return { client, db: db as ConsoleDatabase }
}

const asUser = (role: (typeof roles)[number] | "outside") => ({ origin: "https://console.test", "x-test-team": "t1", "x-test-user": `u-${role}` })
const asKey = (key: string) => ({ authorization: `Bearer ${key}` })

async function send(name: string, body: unknown, headers: Record<string, string>) {
  const response = await runOperation.fetch(new Request(`https://console.test/api/operations/${name}`, { body: JSON.stringify(body), headers: { "content-type": "application/json", origin: "https://console.test", ...headers }, method: "POST" }))
  return { json: await response.json() as { failure?: { code: string }, ok: boolean, output?: Record<string, unknown> }, status: response.status }
}

async function expectSessionOn(client: ReturnType<typeof createClient>, id: string, user: string, team: string) {
  const [persisted] = (await client.execute({ sql: "select active_organization_id from session where id = ?", args: [id] })).rows
  expect(persisted?.active_organization_id).toBe(team)
  const headers = { origin: "https://console.test", "x-test-team": String(persisted?.active_organization_id), "x-test-user": user }
  const account = await readAccount.fetch(new Request("https://console.test/api/account", { headers }))
  expect(await account.json()).toMatchObject({ teamId: team })
  expect(await send("apps.list", {}, headers)).toMatchObject({ status: 200, json: { output: { team: { id: team } } } })
}

const slugs = async (client: ReturnType<typeof createClient>) => (await client.execute("select slug from organization order by slug")).rows.map(row => String(row.slug))

describe("GET /api/project-team", () => {
  it("finds one accessible team by app URL and respects an explicit project id", async () => {
    const { client, db } = await setup()
    const url = "https://shop.example.com/portal"
    const lookup = async (headers: Record<string, string>, options: { app?: string, kind?: string } = {}) => {
      const query = new URLSearchParams({ project: url, ...options })
      const response = await projectTeam.fetch(new Request(`https://console.test/api/project-team?${query}`, { headers }))
      return { status: response.status, body: await response.json() }
    }
    const owner = asUser("owner")
    const shop = (await createConsoleProjectStore(db, consoleSecret, "t2").create({ createdBy: "u-owner2", url }))!
    expect((await lookup({})).status).toBe(401)
    expect((await lookup(owner)).body).toEqual({ teamId: "t2" })
    expect((await lookup(asUser("outside"))).body).toEqual({ teamId: null })
    await createConsoleProjectStore(db, consoleSecret, "t1").create({ createdBy: "u-owner", url })
    expect((await lookup(owner)).body).toEqual({ teamId: null })
    expect((await lookup(owner, { app: shop.id })).body).toEqual({ teamId: "t2" })
    await client.execute("insert into console_member_apps (member_id, project_ids) values ('m4', '[]')")
    expect((await lookup(owner, { app: shop.id })).body).toEqual({ teamId: null })
    expect((await lookup(owner)).body).toEqual({ teamId: "t1" })
  })

  it("counts only apps for invocation links without removing explicit Comments links", async () => {
    const { db } = await setup()
    const url = "https://docs.example.com"
    const site = (await createConsoleProjectStore(db, consoleSecret, "t1").registerSite({ createdBy: "u-owner", url }))!
    await createConsoleProjectStore(db, consoleSecret, "t2").create({ createdBy: "u-owner2", url })
    const lookup = async (options: Record<string, string>) => {
      const query = new URLSearchParams({ project: url, ...options })
      return (await projectTeam.fetch(new Request(`https://console.test/api/project-team?${query}`, { headers: asUser("owner") }))).json()
    }
    expect(await lookup({ kind: "app" })).toEqual({ teamId: "t2" })
    expect(await lookup({ kind: "app", app: site.id })).toEqual({ teamId: null })
    expect(await lookup({ app: site.id })).toEqual({ teamId: "t1" })
  })
})

describe("teams.create", () => {
  it("lets any signed-in person make a team and makes them its owner", async () => {
    const { client } = await setup()
    for (const role of ["owner", "admin", "member", "outside"] as const) {
      const made = await send("teams.create", { name: ` Team of ${role} `, slug: `team-of-${role}` }, asUser(role))
      expect(made.status, role).toBe(200)
      expect(made.json.output).toMatchObject({ team: { name: `Team of ${role}`, roles: ["owner"], slug: `team-of-${role}` } })
    }
    expect((await client.execute("select role from member where user_id = 'u-outside' and role = 'owner'")).rows).toHaveLength(1)
  })

  it("makes a slug from the name, and takes a logo that is an https URL", async () => {
    const { client } = await setup()
    const made = await send("teams.create", { logoUrl: "https://github.com/vite-hub.png", name: "Docs Team!" }, asUser("outside"))
    expect(made.json.output).toMatchObject({ team: { logo: "https://github.com/vite-hub.png", slug: expect.stringMatching(/^docs-team-[0-9a-f]{6}$/u) } })
    expect((await slugs(client)).length).toBe(3)
  })

  it.each(["Personal", "Personal Studio"])("does not reserve the generated slug for %s", async (name) => {
    await setup()
    const made = await send("teams.create", { name }, asUser("outside"))
    expect(made.status).toBe(200)
    expect(made.json.output).toMatchObject({ team: { slug: expect.stringMatching(/^team-personal(?:-studio)?-[0-9a-f]{6}$/u) } })
  })

  it("refuses a taken slug, a personal slug, a logo that is not https, and an empty name", async () => {
    await setup()
    expect(await send("teams.create", { name: "Again", slug: "acme" }, asUser("owner"))).toMatchObject({ json: { failure: { code: "CONSOLE_TEAM_SLUG_TAKEN" } }, status: 409 })
    expect((await send("teams.create", { name: "Mine", slug: "personal-u-owner" }, asUser("owner"))).status).toBe(400)
    expect((await send("teams.create", { logoUrl: "http://example.com/a.png", name: "Mine" }, asUser("owner"))).status).toBe(400)
    expect((await send("teams.create", { logoUrl: "javascript:alert(1)", name: "Mine" }, asUser("owner"))).status).toBe(400)
    expect((await send("teams.create", { name: "   " }, asUser("owner"))).status).toBe(400)
    expect((await send("teams.create", { name: "Mine" }, {})).status).toBe(401)
  })

  it("lets an account-wide key make a team, and refuses a key made in the Console", async () => {
    const { db } = await setup()
    const wide = (await createConsoleApiKey(db, { accountWide: true, name: "vitehub CLI", teamId: "t1", userId: "u-member" }))!
    const bound = (await createConsoleApiKey(db, { name: "CI", teamId: "t1", userId: "u-owner" }))!
    expect((await send("teams.create", { name: "From CLI" }, asKey(wide.key))).status).toBe(200)
    expect(await send("teams.create", { name: "From CI" }, asKey(bound.key))).toMatchObject({ json: { failure: { code: "CONSOLE_TEAM_FORBIDDEN" } }, status: 403 })
  })
})

describe("teams.update", () => {
  const cases = [["owner", 200], ["admin", 200], ["member", 403], ["outside", 403]] as const

  it.each(cases)("%s gets %i", async (role, status) => {
    const { client } = await setup()
    const result = await send("teams.update", { name: "Acme Inc", slug: "acme-inc", team: "t1" }, asUser(role))
    expect(result.status).toBe(status)
    expect(await slugs(client)).toEqual(status === 200 ? ["acme-inc", "beta"] : ["acme", "beta"])
    if (status === 200) expect(result.json.output).toMatchObject({ team: { id: "t1", name: "Acme Inc", roles: [role], slug: "acme-inc" } })
    if (role === "outside") expect(result.json.failure?.code).toBe("CONSOLE_TEAM_REQUIRED")
  })

  it("sets the logo, and removes it with null", async () => {
    await setup()
    const set = await send("teams.update", { logoUrl: "https://github.com/vite-hub.png", team: "acme" }, asUser("admin"))
    expect(set.json.output).toMatchObject({ team: { logo: "https://github.com/vite-hub.png", name: "Acme" } })
    const cleared = await send("teams.update", { logoUrl: null, team: "acme" }, asUser("admin"))
    expect(cleared.json.output).toMatchObject({ team: { logo: null } })
    expect((await send("teams.update", { logoUrl: "http://example.com/a.png", team: "acme" }, asUser("admin"))).status).toBe(400)
  })

  it("refuses a slug of another team and a call with nothing to change", async () => {
    await setup()
    expect(await send("teams.update", { slug: "beta", team: "t1" }, asUser("owner"))).toMatchObject({ json: { failure: { code: "CONSOLE_TEAM_SLUG_TAKEN" } }, status: 409 })
    expect((await send("teams.update", { slug: "acme", team: "t1" }, asUser("owner"))).status).toBe(200)
    expect((await send("teams.update", { team: "t1" }, asUser("owner"))).status).toBe(400)
  })

  it("follows the role at each call for a key, and refuses a key for some projects", async () => {
    const { client, db } = await setup()
    const wide = (await createConsoleApiKey(db, { accountWide: true, name: "vitehub CLI", teamId: "t1", userId: "u-admin" }))!
    expect((await send("teams.update", { name: "By key", team: "t1" }, asKey(wide.key))).status).toBe(200)
    expect((await send("teams.update", { name: "By key", team: "t2" }, asKey(wide.key))).status).toBe(403)
    await client.execute("update member set role = 'member' where id = 'm2'")
    expect((await send("teams.update", { name: "Again", team: "t1" }, asKey(wide.key))).status).toBe(403)
    const some = (await createConsoleApiKey(db, { name: "Some", projectIds: ["p1"], teamId: "t1", userId: "u-owner" }))!
    expect((await send("teams.update", { name: "Some" }, asKey(some.key))).status).toBe(403)
  })
})

describe("teams.archive", () => {
  const cases = [["owner", 200], ["admin", 403], ["member", 403], ["outside", 403]] as const

  it.each(cases)("%s gets %i", async (role, status) => {
    const { client } = await setup()
    const result = await send("teams.archive", { team: "t1" }, asUser(role))
    expect(result.status).toBe(status)
    expect(await slugs(client)).toEqual(["acme", "beta"])
    expect((await client.execute("select id from member where organization_id = 't1'")).rows).toHaveLength(3)
    expect((await client.execute("select team_id, archived_by from console_archived_teams")).rows).toEqual(status === 200 ? [{ archived_by: "u-owner", team_id: "t1" }] : [])
    if (status === 200) expect(result.json.output).toEqual({ archived: { id: "t1", name: "Acme", slug: "acme" } })
  })

  it("hides the team from its members, and a restore returns it with its memberships", async () => {
    const { client } = await setup()
    const onBeta = { ...asUser("owner"), "x-test-team": "t2" }
    expect((await send("teams.archive", { team: "t1" }, asUser("owner"))).status).toBe(200)
    expect((await send("teams.list", {}, onBeta)).json.output).toMatchObject({ teams: [{ id: "t2" }] })
    for (const role of ["admin", "member"] as const) expect(await send("apps.list", { team: "t1" }, asUser(role)), role).toMatchObject({ json: { failure: { code: "CONSOLE_TEAM_REQUIRED" } }, status: 403 })
    expect((await send("teams.update", { name: "Hidden", team: "t1" }, onBeta)).status).toBe(403)
    expect((await send("trash.list", {}, onBeta)).json.output).toEqual({ items: [{ archivedAt: expect.any(Number), archivedBy: { id: "u-owner", name: "u-owner" }, id: "t1", kind: "team", name: "Acme", purgeable: true, team: { id: "t1", name: "Acme" }, url: null }] })
    await client.execute({ sql: "insert into member (id, organization_id, user_id, role, created_at) values ('m6', 't2', 'u-admin', 'member', ?)", args: [Date.now()] })
    expect((await send("trash.list", {}, { ...asUser("admin"), "x-test-team": "t2" })).json.output).toMatchObject({ items: [{ id: "t1", purgeable: false }] })
    expect(await send("trash.restore", { id: "t1", kind: "team" }, asUser("member"))).toMatchObject({ json: { failure: { code: "CONSOLE_TEAM_FORBIDDEN" } }, status: 403 })
    expect(await send("trash.restore", { id: "t1", kind: "team" }, asUser("outside"))).toMatchObject({ json: { failure: { code: "CONSOLE_TEAM_REQUIRED" } }, status: 404 })
    const restored = await send("trash.restore", { id: "acme", kind: "team" }, asUser("admin"))
    expect(restored).toMatchObject({ json: { output: { restored: { id: "t1", kind: "team", name: "Acme" } } }, status: 200 })
    expect((await client.execute("select id from member where organization_id = 't1' order by id")).rows.map(row => String(row.id))).toEqual(["m1", "m2", "m3"])
    for (const role of roles) expect((await send("apps.list", { team: "t1" }, asUser(role))).status, role).toBe(200)
    expect((await send("trash.list", {}, onBeta)).json.output).toEqual({ items: [] })
    expect((await send("trash.restore", { id: "t1", kind: "team" }, asUser("owner"))).status).toBe(404)
  })

  it("answers 401 to an API key of the team while the team is in Trash", async () => {
    const { db } = await setup()
    const bound = (await createConsoleApiKey(db, { name: "CI", teamId: "t1", userId: "u-admin" }))!
    expect((await send("apps.list", {}, asKey(bound.key))).status).toBe(200)
    expect(await send("teams.archive", {}, asKey(bound.key))).toMatchObject({ json: { failure: { code: "CONSOLE_TEAM_FORBIDDEN" } }, status: 403 })
    expect((await send("teams.archive", { team: "t1" }, asUser("owner"))).status).toBe(200)
    expect((await send("apps.list", {}, asKey(bound.key))).status).toBe(401)
    expect((await send("trash.restore", { id: "t1", kind: "team" }, asUser("owner"))).status).toBe(200)
    expect((await send("apps.list", {}, asKey(bound.key))).status).toBe(200)
  })

  it("refuses while the team has linked apps, and moves it to Trash after they are in Trash", async () => {
    const { client, db } = await setup()
    const now = Date.now()
    await client.execute({ sql: "insert into session (id, expires_at, token, updated_at, user_id, active_organization_id) values ('s1', ?, 's1', ?, 'u-owner', 't1')", args: [now + 1e6, now] })
    await createConsoleApiKey(db, { accountWide: true, name: "vitehub CLI", teamId: "t1", userId: "u-owner" })
    const store = createConsoleProjectStore(db, consoleSecret, "t1")
    const app = (await store.create({ createdBy: "u-owner", url: "https://docs.example.com" }))!
    const refused = await send("teams.archive", { team: "t1" }, asUser("owner"))
    expect(refused).toMatchObject({ json: { failure: { code: "CONSOLE_TEAM_HAS_APPS" } }, status: 409 })
    expect((await client.execute("select team_id from console_archived_teams")).rows).toEqual([])
    expect((await client.execute("select active_organization_id from session")).rows.map(row => row.active_organization_id)).toEqual(["t1"])
    expect(await store.archive(app.id, "u-owner")).toMatchObject({ id: app.id })
    expect((await send("teams.archive", { team: "t1" }, asUser("owner"))).status).toBe(200)
    expect((await client.execute("select team_id from console_api_keys")).rows.map(row => row.team_id)).toEqual(["t2"])
  })

  it("keeps an account-wide key working when its default team goes to Trash", async () => {
    const { db } = await setup()
    const wide = (await createConsoleApiKey(db, { accountWide: true, name: "vitehub CLI", teamId: "t1", userId: "u-owner" }))!
    expect((await send("teams.archive", { team: "t1" }, asUser("owner"))).status).toBe(200)
    expect(await send("apps.list", {}, asKey(wide.key))).toMatchObject({ status: 200, json: { output: { team: { id: "t2" } } } })
    expect((await send("trash.list", {}, asKey(wide.key))).json.output).toMatchObject({ items: [{ id: "t1", kind: "team" }] })
  })

  it("refuses an invitation to a team in Trash until the team is restored", async () => {
    const { client } = await setup()
    const now = Date.now()
    await client.execute({ sql: "insert into invitation (id, organization_id, email, role, status, expires_at, created_at, inviter_id) values ('i1', 't1', 'u-outside@example.com', 'owner', 'pending', ?, ?, 'u-owner')", args: [now + 1e6, now] })
    expect((await send("teams.archive", { team: "t1" }, asUser("owner"))).status).toBe(200)
    const outside = { origin: "https://console.test", "x-test-team": "", "x-test-user": "u-outside" }
    expect(await send("invitations.accept", { id: "i1" }, outside)).toMatchObject({ json: { failure: { code: "CONSOLE_INVITATION_NOT_FOUND" } }, status: 404 })
    expect((await client.execute("select user_id from member where organization_id = 't1' and user_id = 'u-outside'")).rows).toEqual([])
    expect((await send("trash.restore", { id: "t1", kind: "team" }, asUser("owner"))).status).toBe(200)
    expect((await send("invitations.accept", { id: "i1" }, outside)).status).toBe(200)
  })

  it("lets an account-wide key move a team that the person owns to Trash and restore it", async () => {
    const { client, db } = await setup()
    const wide = (await createConsoleApiKey(db, { accountWide: true, name: "vitehub CLI", teamId: "t2", userId: "u-owner" }))!
    expect((await send("teams.archive", { team: "t2" }, asKey(wide.key))).status).toBe(403)
    expect((await send("teams.archive", { team: "acme" }, asKey(wide.key))).status).toBe(200)
    expect((await send("trash.list", {}, asKey(wide.key))).json.output).toMatchObject({ items: [{ id: "t1", kind: "team" }] })
    expect((await send("trash.restore", { id: "t1", kind: "team" }, asKey(wide.key))).status).toBe(200)
    expect((await client.execute("select team_id from console_archived_teams")).rows).toEqual([])
  })

  it("keeps the slug of a team in Trash for that team", async () => {
    await setup()
    expect((await send("teams.archive", { team: "t1" }, asUser("owner"))).status).toBe(200)
    const onBeta = { origin: "https://console.test", "x-test-team": "t2", "x-test-user": "u-owner2" }
    expect(await send("teams.create", { name: "Again", slug: "acme" }, onBeta)).toMatchObject({ json: { failure: { code: "CONSOLE_TEAM_SLUG_IN_TRASH" } }, status: 409 })
    expect(await send("teams.update", { slug: "acme", team: "t2" }, onBeta)).toMatchObject({ json: { failure: { code: "CONSOLE_TEAM_SLUG_IN_TRASH" } }, status: 409 })
    expect((await send("trash.purge", { confirm: true, id: "t1", kind: "team" }, asUser("owner"))).status).toBe(200)
    expect((await send("teams.create", { name: "Again", slug: "acme" }, onBeta)).status).toBe(200)
  })

  it("refuses to move a personal team to Trash, and to change its slug", async () => {
    const { client } = await setup()
    const now = Date.now()
    await client.execute({ sql: "insert into organization (id, name, slug, created_at) values ('tp', 'Personal', 'personal-u-owner', ?)", args: [now] })
    await client.execute({ sql: "insert into member (id, organization_id, user_id, role, created_at) values ('m6', 'tp', 'u-owner', 'owner', ?)", args: [now] })
    const owner = { origin: "https://console.test", "x-test-team": "tp", "x-test-user": "u-owner" }
    expect(await send("teams.archive", { team: "tp" }, owner)).toMatchObject({ json: { failure: { code: "CONSOLE_TEAM_PERSONAL" } }, status: 409 })
    expect(await send("teams.update", { slug: "mine", team: "tp" }, owner)).toMatchObject({ json: { failure: { code: "CONSOLE_TEAM_PERSONAL" } }, status: 409 })
    expect((await send("teams.update", { name: "Home", team: "tp" }, owner)).status).toBe(200)
    expect((await client.execute("select team_id from console_archived_teams")).rows).toEqual([])
  })

  it("moves affected sessions to another team or clears them if none remains", async () => {
    const { client } = await setup()
    const now = Date.now()
    for (const [id, user, team] of [["s1", "u-owner", "t1"], ["s2", "u-admin", "t1"], ["s3", "u-owner", "t2"]]) {
      await client.execute({ sql: "insert into session (id, expires_at, token, updated_at, user_id, active_organization_id) values (?, ?, ?, ?, ?, ?)", args: [id!, now + 1e6, id!, now, user!, team!] })
    }
    expect((await send("teams.archive", { team: "t1" }, asUser("owner"))).status).toBe(200)
    expect((await client.execute("select id, active_organization_id from session order by id")).rows.map(row => [String(row.id), row.active_organization_id])).toEqual([["s1", "t2"], ["s2", null], ["s3", "t2"]])
    await expectSessionOn(client, "s1", "u-owner", "t2")
  })
})

describe("trash.purge of a team", () => {
  const purge = { confirm: true, id: "t1", kind: "team" }
  const archive = async () => expect((await send("teams.archive", { team: "t1" }, asUser("owner"))).status).toBe(200)

  it("lets only an owner in the Console delete a team in Trash forever", async () => {
    const { client, db } = await setup()
    const wide = (await createConsoleApiKey(db, { accountWide: true, name: "vitehub CLI", teamId: "t2", userId: "u-owner" }))!
    expect(await send("trash.purge", purge, asUser("owner"))).toMatchObject({ json: { failure: { code: "CONSOLE_TEAM_REQUIRED" } }, status: 404 })
    await archive()
    expect((await send("trash.purge", { id: "t1", kind: "team" }, asUser("owner"))).status).toBe(409)
    expect(await send("trash.purge", purge, asUser("admin"))).toMatchObject({ json: { failure: { code: "CONSOLE_TEAM_FORBIDDEN" } }, status: 403 })
    expect(await send("trash.purge", purge, asUser("outside"))).toMatchObject({ json: { failure: { code: "CONSOLE_TEAM_REQUIRED" } }, status: 404 })
    expect(await send("trash.purge", purge, asKey(wide.key))).toMatchObject({ json: { failure: { code: "CONSOLE_TRASH_PURGE_FORBIDDEN" } }, status: 403 })
    expect(await slugs(client)).toEqual(["acme", "beta"])
    expect((await send("trash.purge", purge, asUser("owner"))).json.output).toMatchObject({ purged: { id: "t1", kind: "team", name: "Acme" } })
    expect(await slugs(client)).toEqual(["beta"])
    expect((await client.execute("select id from member where organization_id = 't1'")).rows).toEqual([])
    expect((await client.execute("select team_id from console_archived_teams")).rows).toEqual([])
  })

  it("deletes the apps in the Trash of the team with it", async () => {
    const { client, db } = await setup()
    const store = createConsoleProjectStore(db, consoleSecret, "t1")
    const app = (await store.create({ createdBy: "u-owner", url: "https://docs.example.com" }))!
    await createConsoleProjectStore(db, consoleSecret, "t2").create({ createdBy: "u-owner2", url: "https://docs.example.com" })
    await store.archive(app.id, "u-owner")
    await archive()
    expect((await send("trash.purge", purge, asUser("owner"))).status).toBe(200)
    expect((await client.execute("select team_id from console_projects")).rows).toEqual([{ team_id: "t2" }])
  })

  it("keeps account-wide keys of the team by moving them to another team of their owner, and deletes team-bound keys", async () => {
    const { client, db } = await setup()
    const now = Date.now()
    await client.execute({ sql: "insert into organization (id, name, slug, created_at) values ('tp', 'Personal', 'personal-u-owner', ?)", args: [now] })
    await client.execute({ sql: "insert into member (id, organization_id, user_id, role, created_at) values ('m6', 'tp', 'u-owner', 'owner', ?)", args: [now + 1] })
    const keep = async (user: string, accountWide: boolean) => (await createConsoleApiKey(db, { accountWide, name: "key", teamId: "t1", userId: user }))!
    const ownerWide = await keep("u-owner", true)
    await keep("u-member", true)
    await keep("u-admin", false)
    await keep("u-owner", false)
    await archive()
    expect((await client.execute("select id from console_api_keys")).rows).toHaveLength(4)
    expect((await send("trash.purge", purge, asUser("owner"))).status).toBe(200)
    const teamOf = async () => Object.fromEntries((await client.execute("select id, team_id from console_api_keys")).rows.map(row => [String(row.id), String(row.team_id)]))
    expect(await teamOf()).toEqual({ [ownerWide.apiKey.id]: "tp" })
  })

  it("moves an account-wide key to the oldest other team when its owner has no personal team", async () => {
    const { client, db } = await setup()
    await createConsoleApiKey(db, { accountWide: true, name: "vitehub CLI", teamId: "t1", userId: "u-owner" })
    await archive()
    expect((await send("trash.purge", purge, asUser("owner"))).status).toBe(200)
    expect((await client.execute("select team_id from console_api_keys")).rows.map(row => String(row.team_id))).toEqual(["t2"])
  })

  it("deletes an account-wide key of a member who has no other team", async () => {
    const { client, db } = await setup()
    await createConsoleApiKey(db, { accountWide: true, name: "vitehub CLI", teamId: "t1", userId: "u-member" })
    await archive()
    expect((await send("trash.purge", purge, asUser("owner"))).status).toBe(200)
    expect((await client.execute("select id from console_api_keys")).rows).toEqual([])
  })
})

describe("teams.leave", () => {
  it("lets an admin and a member leave, and refuses the last owner", async () => {
    const { client } = await setup()
    expect(await send("teams.leave", { confirm: true, team: "t1" }, asUser("owner"))).toMatchObject({ json: { failure: { code: "CONSOLE_TEAM_LAST_OWNER" } }, status: 409 })
    for (const role of ["admin", "member"] as const) {
      const left = await send("teams.leave", { confirm: true, team: "t1" }, asUser(role))
      expect(left.status, role).toBe(200)
      expect(left.json.output).toEqual({ left: { id: "t1", name: "Acme", slug: "acme" } })
    }
    expect((await client.execute("select user_id from member where organization_id = 't1'")).rows.map(row => String(row.user_id))).toEqual(["u-owner"])
    expect((await send("teams.leave", { confirm: true, team: "t1" }, asUser("member"))).status).toBe(403)
  })

  it("moves only the departing person's sessions that were on the team", async () => {
    const { client } = await setup()
    const now = Date.now()
    await client.execute({ sql: "insert into member (id, organization_id, user_id, role, created_at) values ('m6', 't2', 'u-member', 'member', ?)", args: [now] })
    for (const [id, user, team] of [["s1", "u-member", "t1"], ["s2", "u-admin", "t1"], ["s3", "u-member", "t2"]]) {
      await client.execute({ sql: "insert into session (id, expires_at, token, updated_at, user_id, active_organization_id) values (?, ?, ?, ?, ?, ?)", args: [id!, now + 1e6, id!, now, user!, team!] })
    }
    expect((await send("teams.leave", { confirm: true, team: "t1" }, asUser("member"))).status).toBe(200)
    expect((await client.execute("select id, active_organization_id from session order by id")).rows.map(row => [String(row.id), row.active_organization_id])).toEqual([["s1", "t2"], ["s2", "t1"], ["s3", "t2"]])
    await expectSessionOn(client, "s1", "u-member", "t2")
  })

  it("lets an owner leave when another owner stays", async () => {
    const { client } = await setup()
    await client.execute("update member set role = 'owner' where id = 'm2'")
    expect((await send("teams.leave", { confirm: true, team: "t1" }, asUser("owner"))).status).toBe(200)
    expect((await send("teams.leave", { confirm: true, team: "t1" }, asUser("outside"))).status).toBe(403)
    expect((await client.execute("select id from member where organization_id = 't1' and role like '%owner%'")).rows).toHaveLength(1)
  })

  it("keeps one owner when both owners try to leave concurrently", async () => {
    const { client } = await setup()
    await client.execute("update member set role = 'admin, owner' where id = 'm2'")
    const input = { confirm: true, team: "t1" }
    const results = await Promise.all([send("teams.leave", input, asUser("owner")), send("teams.leave", input, asUser("admin"))])
    expect(results.map(result => result.status).sort()).toEqual([200, 409])
    expect(results.find(result => result.status === 409)?.json.failure?.code).toBe("CONSOLE_TEAM_LAST_OWNER")
    expect((await client.execute("select id from member where organization_id = 't1' and role like '%owner%'")).rows).toHaveLength(1)
  })

  it("refuses a person who is not in the team, and needs confirm: true", async () => {
    const { client } = await setup()
    expect(await send("teams.leave", { confirm: true, team: "t1" }, asUser("outside"))).toMatchObject({ json: { failure: { code: "CONSOLE_TEAM_REQUIRED" } }, status: 403 })
    expect((await send("teams.leave", { team: "t1" }, asUser("member"))).status).toBe(409)
    expect((await client.execute("select id from member where organization_id = 't1'")).rows).toHaveLength(3)
  })

  it("lets an account-wide key leave a team, and refuses a key made in the Console", async () => {
    const { db } = await setup()
    const wide = (await createConsoleApiKey(db, { accountWide: true, name: "vitehub CLI", teamId: "t1", userId: "u-member" }))!
    const bound = (await createConsoleApiKey(db, { name: "CI", teamId: "t1", userId: "u-admin" }))!
    expect((await send("teams.leave", { confirm: true }, asKey(bound.key))).status).toBe(403)
    expect((await send("teams.leave", { confirm: true, team: "t1" }, asKey(wide.key))).status).toBe(200)
  })
})

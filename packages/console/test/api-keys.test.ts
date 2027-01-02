import { createMcpHandler } from "@vite-hub/mcp/runtime"
import { verifyMcpRequest } from "vite-hub/auth/mcp"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { jsonPost } from "./support/auth.ts"
import { consoleOrigin, consoleTestSecret, limitMember, openConsoleDatabase } from "./support/database.ts"
import { callMcpJsonRpc, createMcpOAuthHarness, loadConsoleMcpTools } from "./support/mcp.ts"

import type { Client } from "@libsql/client"
import type { ConsoleOperationName, ConsoleOperationOutput } from "@vite-hub/internal/console-operations"
import type { Result } from "whocalls"

const state = vi.hoisted(() => ({ db: undefined as unknown, checkAuthMember: vi.fn() }))

vi.mock("vite-hub/database", () => ({ useDatabase: () => ({ db: state.db }) }))
vi.mock("vite-hub/auth/server", () => ({
  checkAuthMember: state.checkAuthMember,
  withAnonymousAuthorization: () => async () => new Response(null, { status: 401 }),
  withAuthorization: (_required: boolean, handler: (request: Request, authorization: unknown) => Promise<Response>) => async (request: Request) => {
    const cookie = request.headers.get("cookie") === "session=ada"
    const user = request.headers.get("x-test-user") ?? (cookie ? "u-ada" : null)
    if (!user) return Response.json({ message: "Unauthorized." }, { status: 401 })
    return handler(request, { session: { activeOrganizationId: request.headers.get("x-test-team") ?? (cookie ? "t-bob" : "") }, user: { email: `${user}@example.com`, id: user, name: user } })
  },
}))

const { createConsoleApiKey, listConsoleApiKeys, revokeConsoleApiKey, verifyConsoleApiKey } = await import("../src/api-keys.ts")
const { createConsoleProjectStore } = await import("../src/projects.ts")
const { default: listProjects } = await import("../server/api/projects/index.get.ts")
const { default: linkProject } = await import("../server/api/projects/index.post.ts")
const { default: archiveProject } = await import("../server/api/projects/[id]/index.delete.ts")
const { default: whoami } = await import("../server/api/whoami.get.ts")
const { default: teams } = await import("../server/api/teams.get.ts")
const { default: revoke } = await import("../server/api/api-keys/[id].delete.ts")
const { default: runOperation } = await import("../server/api/operations/[name].post.ts")
const { consoleOperationMember } = await import("../server/console-operations/context.ts")
const { runConsoleOperation } = await import("../server/console-operations/index.ts")
const { default: mcpHooks } = await import("../server/mcp.ts")

beforeEach(() => {
  vi.stubEnv("VITEHUB_CONSOLE_SECRET", consoleTestSecret)
  vi.stubEnv("VITEHUB_MEMBERS", undefined)
  state.checkAuthMember.mockReset().mockResolvedValue([undefined, undefined])
})
afterEach(() => vi.unstubAllEnvs())

async function setup() {
  const { client, db, rows } = await openConsoleDatabase({
    seed: {
      users: [["u-ada", "Ada"], ["u-bob", "Bob"]],
      teams: [["t-ada", "Ada's team", "t-ada"], ["t-bob", "Bob's team", "t-bob"]],
      members: [["m1", "t-ada", "u-ada", "owner"], ["m2", "t-bob", "u-bob", "owner"], ["m3", "t-bob", "u-ada", "member"]],
    },
  })
  state.db = db
  const link = async (team: string, url: string) => (await createConsoleProjectStore(db, consoleTestSecret, team).create({ url, createdBy: "u-ada" }))!
  const makeKey = async (input: { name?: string, teamId?: string, userId?: string, accountWide?: boolean, days?: number, projectIds?: string[] } = {}) =>
    (await createConsoleApiKey(db, { name: "CLI", teamId: "t-ada", userId: "u-ada", ...input }))!
  const seedThread = (projectId: string) => client.execute({
    sql: "insert into console_comment_threads (id, scope, n, subject_kind, subject_id, anchor, status, author_id, created_at, updated_at) values ('thread', ?, 1, 'page', '/guide', '{}', 'open', 'u-ada', 0, 0)",
    args: [projectId],
  })
  return { client, db, link, makeKey, rows, seedThread }
}

const bearer = (key: string, init: RequestInit & { path?: string, team?: string } = {}) => new Request(`${consoleOrigin}${init.path ?? "/api/projects"}`, { ...init, headers: { authorization: `Bearer ${key}`, "content-type": "application/json", ...(init.team ? { "x-vitehub-team": init.team } : {}) } })
const projectIds = async (response: Response) => ((await response.json()) as { projects: { id: string }[] }).projects.map(project => project.id)
const whoamiOf = async (key: string, team?: string) => await (await whoami.fetch(bearer(key, { path: "/api/whoami", ...(team ? { team } : {}) }))).json()

describe("Console API keys", () => {
  it("reports the same current verified email for CLI and session operations", async () => {
    const { client, db, makeKey } = await setup()
    const { key } = await makeKey({ accountWide: true })
    const cliUser = async () => (await consoleOperationMember({ key: (await verifyConsoleApiKey(db, key))! })).user
    await client.execute("update user set email_verified = 1 where id = 'u-ada'")
    const session = await consoleOperationMember({ team: "t-ada", user: { id: "u-ada", name: "Ada" } })
    expect(session.user).toMatchObject({ email: "ada@example.com", emailVerified: true })
    expect(await cliUser()).toEqual(session.user)
    await client.execute("update user set email = 'new@example.com', email_verified = 0 where id = 'u-ada'")
    expect(await cliUser()).toEqual({ id: "u-ada", name: "Ada", email: "new@example.com" })
  })

  it("lists only the key's team, but lists all memberships for a session", async () => {
    const { makeKey } = await setup()
    const { key } = await makeKey({ name: "CI" })
    const adaTeam = { default: true, id: "t-ada", logo: null, name: "Ada's team", roles: ["owner"], slug: "t-ada" }
    const session = await teams.fetch(new Request(`${consoleOrigin}/api/teams`, { headers: { cookie: "session=ada" } }))
    expect(session.status).toBe(200)
    expect(await session.json()).toEqual({ teams: [
      { ...adaTeam, default: false },
      { default: true, id: "t-bob", logo: null, name: "Bob's team", roles: ["member"], slug: "t-bob" },
    ] })
    const scoped = await teams.fetch(bearer(key, { path: "/api/teams" }))
    expect(scoped.status).toBe(200)
    expect(await scoped.json()).toEqual({ teams: [adaTeam] })
  })

  it("moves a project to Trash with DELETE /api/projects/<id>", async () => {
    const { db, link, makeKey } = await setup()
    const docs = await link("t-ada", "https://docs.example.com")
    const team = await makeKey({ name: "Team" })
    const request = () => archiveProject.fetch(bearer(team.key, { path: `/api/projects/${docs.id}`, method: "DELETE" }))
    const archived = await request()
    expect(archived.status).toBe(200)
    expect(await archived.json()).toMatchObject({ project: { id: docs.id, url: "https://docs.example.com" } })
    const store = createConsoleProjectStore(db, consoleTestSecret, "t-ada")
    expect(await store.get(docs.id)).toBeUndefined()
    expect(await projectIds(await listProjects.fetch(bearer(team.key)))).toEqual([])
    expect(await store.archived()).toMatchObject([{ archivedBy: { id: "u-ada", name: "Ada" }, id: docs.id }])
    const again = await request()
    expect(again.status).toBe(404)
    expect(await again.json()).toMatchObject({ code: "CONSOLE_PROJECT_NOT_FOUND" })
  })

  it("keeps only a hash, and shows the key in no list", async () => {
    const { db, makeKey, rows } = await setup()
    const created = await makeKey({ name: "CI" })
    expect(created.key).toMatch(/^vhk_/)
    const dump = JSON.stringify(await rows("select * from console_api_keys"))
    expect(dump).not.toContain(created.key)
    expect(dump).not.toContain(created.key.slice(8))
    expect(JSON.stringify(await listConsoleApiKeys(db, "u-ada"))).not.toContain(created.key.slice(8))
    expect(await listConsoleApiKeys(db, "u-ada")).toEqual([expect.objectContaining({ id: created.apiKey.id, name: "CI", start: created.key.slice(0, 8), team: { id: "t-ada", name: "Ada's team" } })])
  })

  it("rejects a revoked key, an expired key, a key of a person who left the team, and a key for a team they are not in", async () => {
    const { client, db, makeKey } = await setup()
    expect(await createConsoleApiKey(db, { userId: "u-bob", teamId: "t-ada", name: "Not mine" })).toBeUndefined()

    const revoked = await makeKey({ name: "Revoked" })
    expect(await verifyConsoleApiKey(db, revoked.key)).toBeDefined()
    expect(await revokeConsoleApiKey(db, "u-bob", revoked.apiKey.id)).toBe(false)
    expect(await revokeConsoleApiKey(db, "u-ada", revoked.apiKey.id)).toBe(true)
    expect(await verifyConsoleApiKey(db, revoked.key)).toBeUndefined()
    expect((await listProjects.fetch(bearer(revoked.key))).status).toBe(401)

    const short = await makeKey({ name: "Short", days: 1 })
    expect(await verifyConsoleApiKey(db, short.key, Date.now() + 86_400_001)).toBeUndefined()

    const left = await makeKey({ teamId: "t-bob", name: "Left" })
    expect(await verifyConsoleApiKey(db, left.key)).toMatchObject({ roles: ["member"] })
    await client.execute("delete from member where id = 'm3'")
    expect(await verifyConsoleApiKey(db, left.key)).toBeUndefined()
  })

  it("returns linked project ids in id order even when projects were created in reverse order", async () => {
    const { client, makeKey } = await setup()
    for (const id of ["z", "a"]) {
      await client.execute({
        sql: "insert into console_projects (id, team_id, url, key_sealed, public_key, created_by, created_at) values (?, 't-ada', ?, 'sealed', 'public', 'u-ada', 1)",
        args: [id, `https://${id}.example.com`],
      })
    }
    const { apiKey } = await makeKey({ projectIds: ["z", "a"] })
    expect(apiKey.projectIds).toEqual(["a", "z"])
  })

  it("acts only in the key's team and on the key's projects", async () => {
    const { link, makeKey } = await setup()
    const docs = await link("t-ada", "https://docs.example.com")
    const shop = await link("t-ada", "https://shop.example.com")
    const bobs = await link("t-bob", "https://bob.example.com")

    const team = await makeKey({ name: "Team" })
    const listed = await (await listProjects.fetch(bearer(team.key))).json() as { projects: { id: string }[] }
    expect(listed.projects.map(project => project.id).sort()).toEqual([docs.id, shop.id].sort())

    const scoped = await makeKey({ name: "Docs only", projectIds: [docs.id] })
    const only = await (await listProjects.fetch(bearer(scoped.key))).json() as { projects: { id: string }[] }
    expect(only.projects.map(project => project.id)).toEqual([docs.id])
    const linked = await linkProject.fetch(bearer(scoped.key, { method: "POST", body: JSON.stringify({ url: "https://new.example.com" }) }))
    expect(linked.status).toBe(403)

    expect(JSON.stringify(listed)).not.toContain(bobs.id)

    expect(await (await whoami.fetch(bearer(scoped.key, { path: "/api/whoami" }))).json()).toEqual({
      key: { accountWide: false, expiresAt: scoped.apiKey.expiresAt, id: scoped.apiKey.id },
      projectIds: [docs.id],
      roles: ["owner"],
      team: { id: "t-ada", name: "Ada's team" },
      user: { email: "ada@example.com", id: "u-ada", name: "Ada" },
    })
    expect((await whoami.fetch(new Request(`${consoleOrigin}/api/whoami`))).status).toBe(401)
  })

  it("lets a key revoke only itself", async () => {
    const { db, makeKey } = await setup()
    const first = await makeKey({ name: "First" })
    const second = await makeKey({ name: "Second" })
    expect((await revoke.fetch(bearer(first.key, { method: "DELETE", path: `/api/api-keys/${second.apiKey.id}` }))).status).toBe(403)
    expect((await revoke.fetch(bearer(first.key, { method: "DELETE", path: "/api/api-keys/current" }))).status).toBe(204)
    expect(await verifyConsoleApiKey(db, first.key)).toBeUndefined()
    expect(await verifyConsoleApiKey(db, second.key)).toBeDefined()
  })

  it("checks Auth membership for project access but not for self-revocation", async () => {
    const { db, makeKey } = await setup()
    const key = await makeKey({ name: "CI" })
    const request = bearer(key.key)
    state.checkAuthMember.mockResolvedValue([{ code: "AUTH_NOT_MEMBER", message: "Not a member." }, undefined])

    expect((await listProjects.fetch(request)).status).toBe(403)
    expect(state.checkAuthMember).toHaveBeenCalledWith("u-ada", request)

    vi.stubEnv("VITEHUB_MEMBERS", "github-org:acme")
    state.checkAuthMember.mockClear()
    expect((await revoke.fetch(bearer(key.key, { method: "DELETE", path: "/api/api-keys/current" }))).status).toBe(204)
    expect(state.checkAuthMember).not.toHaveBeenCalled()
    expect(await verifyConsoleApiKey(db, key.key)).toBeUndefined()
  })

  describe("account-wide keys, as `vitehub login` makes them", () => {
    it("acts on a second team of the person, by id or slug, with the role in that team", async () => {
      const { client, db, link, makeKey } = await setup()
      await client.execute("update organization set slug = 'bob-co' where id = 't-bob'")
      const mine = await link("t-ada", "https://docs.example.com")
      const bobs = await link("t-bob", "https://bob.example.com")
      const key = await makeKey({ accountWide: true, name: "vitehub CLI" })
      expect(key.apiKey).toMatchObject({ accountWide: true, team: { id: "t-ada" } })
      expect((await listConsoleApiKeys(db, "u-ada"))[0]).toMatchObject({ accountWide: true })

      expect(await projectIds(await listProjects.fetch(bearer(key.key)))).toEqual([mine.id])
      for (const team of ["t-bob", "bob-co"]) {
        expect(await projectIds(await listProjects.fetch(bearer(key.key, { team })))).toEqual([bobs.id])
        expect(await whoamiOf(key.key, team)).toMatchObject({ key: { accountWide: true }, roles: ["member"], team: { id: "t-bob", name: "Bob's team" } })
      }
      expect(await whoamiOf(key.key)).toMatchObject({ roles: ["owner"], team: { id: "t-ada" } })
      expect((await linkProject.fetch(bearer(key.key, { body: JSON.stringify({ url: "https://new.example.com" }), method: "POST", team: "t-bob" }))).status).toBe(403)
    })

    it("reads the role at each call, so a demotion takes admin operations away at once", async () => {
      const { client, makeKey } = await setup()
      const key = await makeKey({ accountWide: true, name: "vitehub CLI" })
      const link = (team: string, url: string) => linkProject.fetch(bearer(key.key, { body: JSON.stringify({ url }), method: "POST", team }))
      expect((await link("t-bob", "https://one.example.com")).status).toBe(403)
      await client.execute("update member set role = 'admin' where id = 'm3'")
      expect(await whoamiOf(key.key, "t-bob")).toMatchObject({ roles: ["admin"] })
      expect((await link("t-bob", "https://one.example.com")).status).toBe(201)
      await client.execute("update member set role = 'member' where id = 'm3'")
      expect((await link("t-bob", "https://two.example.com")).status).toBe(403)

      expect((await link("t-ada", "https://own.example.com")).status).toBe(201)
      await client.execute("update member set role = 'member' where id = 'm1'")
      expect((await link("t-ada", "https://other.example.com")).status).toBe(403)
      const [owned] = (await (await listProjects.fetch(bearer(key.key))).json() as { projects: { id: string }[] }).projects
      expect((await archiveProject.fetch(bearer(key.key, { method: "DELETE", path: `/api/projects/${owned!.id}` }))).status).toBe(403)
    })

    it("refuses a team that the person is not in with the answer for a team that does not exist", async () => {
      const { makeKey } = await setup()
      const bobs = await makeKey({ accountWide: true, name: "vitehub CLI", teamId: "t-bob", userId: "u-bob" })
      const [notMember, missing] = await Promise.all([whoami.fetch(bearer(bobs.key, { path: "/api/whoami", team: "t-ada" })), whoami.fetch(bearer(bobs.key, { path: "/api/whoami", team: "no-such-team" }))])
      expect(notMember.status).toBe(403)
      expect(await notMember.json()).toEqual({ code: "CONSOLE_TEAM_REQUIRED", message: "Choose a team that you are a member of.", ok: false, status: 403 })
      expect(await missing.json()).toEqual({ code: "CONSOLE_TEAM_REQUIRED", message: "Choose a team that you are a member of.", ok: false, status: 403 })
      expect((await listProjects.fetch(bearer(bobs.key, { team: "t-ada" }))).status).toBe(403)
    })

    it("keeps the projects that the key is limited to, in every team", async () => {
      const { link, makeKey } = await setup()
      const docs = await link("t-ada", "https://docs.example.com")
      await link("t-ada", "https://shop.example.com")
      await link("t-bob", "https://bob.example.com")
      const key = await makeKey({ accountWide: true, name: "vitehub CLI", projectIds: [docs.id] })
      expect(await projectIds(await listProjects.fetch(bearer(key.key)))).toEqual([docs.id])
      expect(await projectIds(await listProjects.fetch(bearer(key.key, { team: "t-bob" })))).toEqual([])
      expect(await whoamiOf(key.key, "t-bob")).toMatchObject({ projectIds: [docs.id] })
      expect((await linkProject.fetch(bearer(key.key, { body: JSON.stringify({ url: "https://new.example.com" }), method: "POST", team: "t-ada" }))).status).toBe(403)
    })

    it("still acts on other teams after the person left the key's team, and then needs a team", async () => {
      const { client, db, makeKey } = await setup()
      const key = await makeKey({ accountWide: true, name: "vitehub CLI", teamId: "t-bob" })
      await client.execute("delete from member where id = 'm3'")
      expect(await verifyConsoleApiKey(db, key.key)).toMatchObject({ accountWide: true, roles: [], teamId: "t-bob" })
      const none = await whoami.fetch(bearer(key.key, { path: "/api/whoami" }))
      expect(none.status).toBe(403)
      expect(await none.json()).toMatchObject({ code: "CONSOLE_TEAM_REQUIRED" })
      expect(await whoamiOf(key.key, "t-ada")).toMatchObject({ roles: ["owner"], team: { id: "t-ada" } })
    })

    it("lists every team and marks the default one, whatever team the call names", async () => {
      const { makeKey } = await setup()
      const key = await makeKey({ accountWide: true, name: "vitehub CLI", teamId: "t-bob" })
      const expected = [{ default: false, id: "t-ada", name: "Ada's team", roles: ["owner"] }, { default: true, id: "t-bob", name: "Bob's team", roles: ["member"] }]
      for (const team of [undefined, "t-ada", "no-such-team"]) {
        const answer = await teams.fetch(bearer(key.key, { path: "/api/teams", ...(team ? { team } : {}) })).then(response => response.json()) as { teams: object[] }
        expect(answer.teams).toMatchObject(expected)
      }
    })

    it("enforces the target team's member app policy when an account-wide key switches teams", async () => {
      const { client, link, makeKey } = await setup()
      const adaApp = await link("t-ada", "https://ada.example.com")
      const bobAllowed = await link("t-bob", "https://bob-allowed.example.com")
      await link("t-bob", "https://bob-hidden.example.com")
      await limitMember(client, "m3", { [bobAllowed.id]: null })
      const key = await makeKey({ accountWide: true, name: "vitehub CLI", teamId: "t-ada" })
      expect(await projectIds(await listProjects.fetch(bearer(key.key)))).toEqual([adaApp.id])
      expect(await projectIds(await listProjects.fetch(bearer(key.key, { team: "t-bob" })))).toEqual([bobAllowed.id])
    })
  })

  it("keeps a key made in the Console to its own team", async () => {
    const { client, link, makeKey } = await setup()
    await link("t-bob", "https://bob.example.com")
    const key = await makeKey({ name: "CI" })
    expect(key.apiKey.accountWide).toBe(false)
    expect(await client.execute("select account_wide from console_api_keys")).toMatchObject({ rows: [{ account_wide: 0 }] })
    const refused = { code: "CONSOLE_TEAM_REQUIRED", message: "Choose a team that you are a member of. A key that you made in the Console acts only on its own team.", ok: false, status: 403 }
    for (const team of ["t-bob", "no-such-team"]) {
      const response = await listProjects.fetch(bearer(key.key, { team }))
      expect(response.status).toBe(403)
      expect(await response.json()).toEqual(refused)
    }
    for (const team of ["t-ada", " t-ada "]) expect((await listProjects.fetch(bearer(key.key, { team }))).status).toBe(200)
    expect(await whoamiOf(key.key, "t-ada")).toMatchObject({ key: { accountWide: false }, team: { id: "t-ada" } })
  })
})

function send(name: string, body: unknown, headers: Record<string, string>) {
  return runOperation.fetch(jsonPost(`${consoleOrigin}/api/operations/${name}`, body, headers))
}

const asKey = (key: string) => ({ authorization: `Bearer ${key}` })
const asSession = (user: string, team: string) => ({ origin: consoleOrigin, "x-test-team": team, "x-test-user": user })

describe("POST /api/operations/:name", () => {
  it("runs an operation for a CLI key on the team of the key", async () => {
    const { link, makeKey } = await setup()
    const docs = await link("t-ada", "https://docs.example.com")
    const { key } = await makeKey()
    const apps = await send("apps.list", {}, asKey(key))
    expect(apps.status).toBe(200)
    expect(await apps.json()).toMatchObject({ ok: true, output: { apps: [{ id: docs.id }], team: { id: "t-ada", name: "Ada's team", role: "owner" } } })
    expect(await (await send("teams.list", {}, asKey(key))).json()).toMatchObject({ output: { teams: [{ default: true, id: "t-ada" }] } })
    expect(await (await send("account.whoami", { team: "t-ada" }, asKey(key))).json()).toMatchObject({ output: { key: { id: expect.any(String) }, team: { id: "t-ada" }, user: { id: "u-ada" } } })
  })

  it("runs an operation for a session on the team that it opened, or on the team of the input", async () => {
    const { link } = await setup()
    const docs = await link("t-ada", "https://docs.example.com")
    const shop = await link("t-bob", "https://shop.example.com")
    expect(await (await send("apps.list", {}, asSession("u-ada", "t-bob"))).json()).toMatchObject({ output: { apps: [{ id: shop.id }], team: { id: "t-bob", role: "member" } } })
    expect(await (await send("apps.list", { team: "t-ada" }, asSession("u-ada", "t-bob"))).json()).toMatchObject({ output: { apps: [{ id: docs.id }], team: { id: "t-ada" } } })
    expect((await send("apps.list", {}, {})).status).toBe(401)
  })

  it("refuses a team that the caller is not a member of", async () => {
    const { makeKey } = await setup()
    const session = await send("apps.list", { team: "t-ada" }, asSession("u-bob", "t-bob"))
    expect(session.status).toBe(403)
    expect(await session.json()).toMatchObject({ failure: { code: "CONSOLE_TEAM_REQUIRED", why: "Choose a team that you are a member of." }, ok: false })
    const { key } = await makeKey()
    const other = await send("apps.list", { team: "t-bob" }, asKey(key))
    expect(other.status).toBe(403)
    expect(await other.json()).toMatchObject({ failure: { code: "CONSOLE_TEAM_REQUIRED" } })
  })

  it("lets an account-wide key name any team of the person in the team input, and ignores the team header", async () => {
    const { client, link, makeKey } = await setup()
    await client.execute("update organization set slug = 'bob-co' where id = 't-bob'")
    await link("t-ada", "https://docs.example.com")
    const shop = await link("t-bob", "https://shop.example.com")
    const { key } = await makeKey({ accountWide: true, name: "vitehub CLI" })
    for (const team of ["t-bob", "bob-co"]) {
      expect(await (await send("apps.list", { team }, asKey(key))).json()).toMatchObject({ output: { apps: [{ id: shop.id }], team: { id: "t-bob", role: "member" } } })
    }
    expect(await (await send("account.whoami", {}, asKey(key))).json()).toMatchObject({ output: { key: { accountWide: true }, team: { id: "t-ada" } } })
    expect(await (await send("apps.list", {}, { ...asKey(key), "x-vitehub-team": "t-bob" })).json()).toMatchObject({ output: { team: { id: "t-ada" } } })
    expect(await (await send("teams.list", {}, asKey(key))).json()).toMatchObject({ output: { teams: [{ default: true, id: "t-ada" }, { default: false, id: "t-bob" }] } })

    const bob = await makeKey({ accountWide: true, name: "vitehub CLI", teamId: "t-bob", userId: "u-bob" })
    const missing = await send("apps.list", { team: "no-such-team" }, asKey(bob.key))
    const outsider = await send("apps.list", { team: "t-ada" }, asKey(bob.key))
    expect(missing.status).toBe(403)
    expect(outsider.status).toBe(403)
    const { durationMs: missingMs, ...missingResult } = await missing.json() as Result
    const { durationMs: outsiderMs, ...outsiderResult } = await outsider.json() as Result
    expect(missingMs).toBeTypeOf("number")
    expect(outsiderMs).toBeTypeOf("number")
    expect(missingResult).toEqual(outsiderResult)
  })

  it("keeps the project and its hosted comments when a session request is not same-origin", async () => {
    const { db, link, rows, seedThread } = await setup()
    const docs = await link("t-ada", "https://docs.example.com")
    await seedThread(docs.id)
    const input = { id: docs.id, team: "t-ada" }
    const requests: Record<string, string>[] = [{}, { origin: "https://sibling.console.test" }, { origin: consoleOrigin, "sec-fetch-site": "same-site" }]
    for (const headers of requests) {
      const refused = await send("apps.archive", input, { cookie: "session=ada", ...headers })
      expect(refused.status).toBe(403)
      expect(await refused.json()).toMatchObject({ failure: { code: "CONSOLE_OPERATION_ORIGIN_FORBIDDEN" } })
    }
    expect(await createConsoleProjectStore(db, consoleTestSecret, "t-ada").get(docs.id)).toBeDefined()
    expect(await rows("select id from console_comment_threads")).toEqual([{ id: "thread" }])
  })

  it("uses the configured public origin behind a proxy", async () => {
    await setup()
    vi.stubEnv("VITEHUB_PUBLIC_URL", "https://public.console.test")
    const response = await send("apps.list", {}, { cookie: "session=ada", origin: "https://public.console.test", "sec-fetch-site": "same-origin" })
    expect(response.status).toBe(200)
  })

  it("requires the JSON media type and accepts a charset parameter for bearer keys", async () => {
    const { makeKey } = await setup()
    const { key } = await makeKey()
    const refused = await send("apps.list", {}, { ...asKey(key), "content-type": "text/plain" })
    expect(refused.status).toBe(415)
    expect(await refused.json()).toMatchObject({ failure: { code: "WHOCALLS_UNSUPPORTED_MEDIA_TYPE" } })
    expect((await send("apps.list", {}, { ...asKey(key), "content-type": "application/json; charset=utf-8" })).status).toBe(200)
  })

  it("moves an app to Trash without a confirm key, and a restore returns it with its key and its hosted comments", async () => {
    const { db, link, makeKey, rows, seedThread } = await setup()
    const docs = await link("t-ada", "https://docs.example.com")
    const store = createConsoleProjectStore(db, consoleTestSecret, "t-ada")
    const signingKey = (await store.target(docs.id))!.key
    await seedThread(docs.id)
    const { key } = await makeKey()
    const appIds = async () => (await (await send("apps.list", {}, asKey(key))).json() as { output: { apps: { id: string }[] } }).output.apps.map(app => app.id)
    const archived = await send("apps.archive", { id: docs.id }, asKey(key))
    expect(await archived.json()).toMatchObject({ ok: true, output: { app: { id: docs.id }, archived: docs.id } })
    expect(await appIds()).toEqual([])
    expect(await store.target(docs.id)).toBeUndefined()
    expect((await send("apps.rename", { id: docs.id, label: "Hidden" }, asKey(key))).status).toBe(404)
    expect((await send("apps.archive", { id: docs.id }, asKey(key))).status).toBe(404)
    const linked = await send("apps.link", { url: "https://docs.example.com" }, asKey(key))
    expect(linked.status).toBe(409)
    expect(await linked.json()).toMatchObject({ failure: { code: "CONSOLE_PROJECT_IN_TRASH" } })
    expect(await (await send("trash.list", {}, asKey(key))).json()).toMatchObject({ output: { items: [{ archivedBy: { id: "u-ada", name: "Ada" }, id: docs.id, kind: "app", name: "docs.example.com", team: { id: "t-ada" }, url: "https://docs.example.com" }] } })
    const restored = await send("trash.restore", { id: docs.id, kind: "app" }, asKey(key))
    expect(await restored.json()).toMatchObject({ ok: true, output: { restored: { id: docs.id, kind: "app" } } })
    expect(await appIds()).toEqual([docs.id])
    expect((await store.target(docs.id))!.key).toEqual(signingKey)
    expect(await rows("select id, scope from console_comment_threads")).toEqual([{ id: "thread", scope: docs.id }])
    expect((await send("trash.restore", { id: docs.id, kind: "app" }, asKey(key))).status).toBe(404)
  })

  it("lets only owners and admins see, restore, and delete the apps in Trash", async () => {
    const { db, link } = await setup()
    const shop = await link("t-bob", "https://shop.example.com")
    await createConsoleProjectStore(db, consoleTestSecret, "t-bob").archive(shop.id, "u-bob")
    const member = asSession("u-ada", "t-bob")
    expect(await (await send("trash.list", {}, member)).json()).toMatchObject({ output: { items: [] } })
    for (const [name, input] of [["apps.archive", { id: shop.id }], ["trash.restore", { id: shop.id, kind: "app" }], ["trash.purge", { confirm: true, id: shop.id, kind: "app" }]] as const) {
      const refused = await send(name, input, member)
      expect(refused.status, name).toBe(403)
      expect(await refused.json()).toMatchObject({ failure: { code: "CONSOLE_PROJECT_FORBIDDEN" } })
    }
    expect((await send("trash.restore", { id: shop.id, kind: "app" }, asSession("u-ada", "t-ada"))).status).toBe(404)
    expect(await createConsoleProjectStore(db, consoleTestSecret, "t-bob").archived()).toHaveLength(1)
  })

  it("deletes an app in Trash forever only for a confirmed call from the Console", async () => {
    const { db, link, makeKey, rows, seedThread } = await setup()
    const docs = await link("t-ada", "https://docs.example.com")
    const store = createConsoleProjectStore(db, consoleTestSecret, "t-ada")
    await seedThread(docs.id)
    const { key } = await makeKey({ accountWide: true })
    const owner = asSession("u-ada", "t-ada")
    const input = { confirm: true, id: docs.id, kind: "app" }
    expect((await send("trash.purge", input, owner)).status).toBe(404)
    await store.archive(docs.id, "u-ada")
    const unconfirmed = await send("trash.purge", { id: docs.id, kind: "app" }, owner)
    expect(unconfirmed.status).toBe(409)
    expect(await unconfirmed.json()).toMatchObject({ failure: { code: "CONSOLE_OPERATION_UNCONFIRMED" } })
    const byKey = await send("trash.purge", input, asKey(key))
    expect(byKey.status).toBe(403)
    expect(await byKey.json()).toMatchObject({ failure: { code: "CONSOLE_TRASH_PURGE_FORBIDDEN" } })
    expect(await store.archived()).toHaveLength(1)
    const purged = await send("trash.purge", input, owner)
    expect(await purged.json()).toMatchObject({ ok: true, output: { purged: { id: docs.id, kind: "app" } } })
    expect(await store.archived()).toEqual([])
    expect(await rows("select id from console_comment_threads")).toEqual([])
    expect((await send("apps.link", { url: "https://docs.example.com" }, asKey(key))).status).toBe(200)
  })

  it("refuses an unknown operation and input that does not match the schema", async () => {
    const { makeKey } = await setup()
    const { key } = await makeKey()
    const unknown = await send("apps.missing", {}, asKey(key))
    expect(unknown.status).toBe(404)
    expect(await unknown.json()).toMatchObject({ failure: { code: "WHOCALLS_UNKNOWN_OPERATION" } })
    const invalid = await send("apps.check", {}, asKey(key))
    expect(invalid.status).toBe(400)
    expect(await invalid.json()).toMatchObject({ failure: { code: "WHOCALLS_INVALID_INPUT" } })
  })
})

async function operation<Name extends ConsoleOperationName>(name: Name, body: unknown, headers: Record<string, string>) {
  const response = await send(name, body, headers)
  return { body: await response.json() as { failure?: { code: string }, ok: boolean, output: ConsoleOperationOutput<Name> }, status: response.status }
}

function grantOf(client: Client) {
  const now = Date.now()
  return async (clientId: string, userId: string) => {
    await client.execute({ sql: "insert into oauth_client (id, client_id, redirect_uris, name, disabled, created_at, updated_at) values (?, ?, '[\"http://127.0.0.1/callback\"]', 'Example client', 0, ?, ?)", args: [`row-${clientId}`, clientId, now, now] })
    await client.execute({ sql: "insert into oauth_consent (id, client_id, user_id, scopes, created_at, updated_at) values (?, ?, ?, '[]', ?, ?)", args: [`consent-${clientId}`, clientId, userId, now, now] })
    await client.execute({ sql: "insert into oauth_access_token (id, client_id, user_id, scopes, created_at, expires_at) values (?, ?, ?, '[]', ?, ?)", args: [`access-${clientId}`, clientId, userId, now, now + 86_400_000] })
  }
}

describe("Console key, MCP connection, and account operations", () => {
  it("refuses an empty project allowlist instead of creating a team-wide key", async () => {
    await setup()
    const ada = asSession("u-ada", "t-ada")
    expect(await operation("keys.create", { confirm: true, name: "CI", projectIds: [] }, ada)).toMatchObject({ body: { failure: { code: "WHOCALLS_INVALID_INPUT" } }, status: 400 })
    expect((await operation("keys.list", {}, ada)).body.output.apiKeys).toEqual([])
  })

  it("lets a member of a team make, list, and revoke their own keys, and refuses a team that they are not in", async () => {
    await setup()
    const ada = asSession("u-ada", "t-ada")
    const created = await operation("keys.create", { confirm: true, days: 30, name: "CI", team: "t-bob" }, ada)
    expect(created.status).toBe(200)
    expect(created.body.output.apiKey).toMatchObject({ accountWide: false, name: "CI", projectIds: null, team: { id: "t-bob" } })
    expect(created.body.output.key).toMatch(/^vhk_/)

    const listed = await operation("keys.list", {}, ada)
    expect(JSON.stringify(listed.body)).not.toContain(created.body.output.key)
    expect(listed.body.output.apiKeys.map(key => key.id)).toEqual([created.body.output.apiKey.id])
    expect((await operation("keys.list", { team: "t-ada" }, ada)).body.output.apiKeys).toEqual([])
    expect((await operation("keys.list", {}, asSession("u-bob", "t-bob"))).body.output.apiKeys).toEqual([])

    const stranger = await operation("keys.create", { confirm: true, name: "Nope", team: "t-ada" }, asSession("u-bob", "t-bob"))
    expect(stranger.status).toBe(403)
    expect(await operation("keys.revoke", { confirm: true, id: created.body.output.apiKey.id }, asSession("u-bob", "t-bob"))).toMatchObject({ body: { failure: { code: "CONSOLE_API_KEY_NOT_FOUND" } }, status: 404 })
    expect((await operation("keys.revoke", { confirm: true, id: created.body.output.apiKey.id }, ada)).body.output).toEqual({ revoked: created.body.output.apiKey.id })
    expect((await operation("keys.list", {}, ada)).body.output.apiKeys).toEqual([])
  })

  it("stops a key that the person revoked", async () => {
    const { db } = await setup()
    const ada = asSession("u-ada", "t-bob")
    const { body } = await operation("keys.create", { confirm: true, name: "CI" }, ada)
    const { key, apiKey } = body.output
    expect(await verifyConsoleApiKey(db, key)).toBeDefined()
    expect((await listProjects.fetch(new Request(`${consoleOrigin}/api/projects`, { headers: asKey(key) }))).status).toBe(200)
    await operation("keys.revoke", { confirm: true, id: apiKey.id }, ada)
    expect((await listProjects.fetch(new Request(`${consoleOrigin}/api/projects`, { headers: asKey(key) }))).status).toBe(401)
  })

  it("lets an account-wide key manage keys, and refuses a team key and a project-limited key", async () => {
    const { makeKey } = await setup()
    const wide = await makeKey({ accountWide: true, name: "login" })
    const team = await makeKey({ name: "team" })
    const limited = await makeKey({ accountWide: true, name: "limited", projectIds: ["p1"] })
    const made = await operation("keys.create", { confirm: true, name: "From CLI" }, asKey(wide.key))
    expect(made.body.output.apiKey).toMatchObject({ accountWide: false, team: { id: "t-ada" } })
    expect((await operation("keys.list", {}, asKey(wide.key))).body.output.apiKeys).toHaveLength(4)
    for (const refused of [team.key, limited.key]) {
      expect(await operation("keys.list", {}, asKey(refused))).toMatchObject({ body: { failure: { code: "CONSOLE_API_KEY_FORBIDDEN" } }, status: 403 })
      expect((await operation("keys.create", { confirm: true, name: "Copy" }, asKey(refused))).status).toBe(403)
      expect((await operation("keys.revoke", { confirm: true, id: wide.apiKey.id }, asKey(refused))).status).toBe(403)
      expect((await operation("mcp-connections.list", {}, asKey(refused))).status).toBe(403)
      expect((await operation("account.update", { name: "Mallory" }, asKey(refused))).status).toBe(403)
    }
  })

  it("refuses a destructive call without confirm, also from the MCP", async () => {
    const { client, makeKey } = await setup()
    const grant = grantOf(client)
    await grant("client-1", "u-ada")
    const { apiKey } = await makeKey({ name: "CI" })
    const mcp = { identity: { user: { id: "u-ada" } }, request: new Request(consoleOrigin), surface: "mcp" } as const
    for (const [name, input] of [["keys.create", { name: "CI" }], ["keys.revoke", { id: apiKey.id }], ["mcp-connections.revoke", { clientId: "client-1" }]] as const) {
      await expect(runConsoleOperation(name, input, mcp), name).rejects.toMatchObject({ code: "CONSOLE_OPERATION_UNCONFIRMED", status: 409 })
      await expect(runConsoleOperation(name, { ...input, confirm: false }, mcp), name).rejects.toMatchObject({ status: 400 })
    }
    expect((await operation("mcp-connections.list", {}, asSession("u-ada", "t-ada"))).body.output.connections).toHaveLength(1)
    expect((await operation("keys.list", {}, asSession("u-ada", "t-ada"))).body.output.apiKeys).toHaveLength(1)
  })

  it("ends the MCP access of a connection that the person revokes", async () => {
    const { client, rows } = await setup()
    const grant = grantOf(client)
    await grant("client-1", "u-ada")
    await grant("client-2", "u-bob")
    const ada = asSession("u-ada", "t-ada")
    expect((await operation("mcp-connections.list", {}, ada)).body.output.connections).toMatchObject([{ clientId: "client-1", name: "Example client" }])
    expect((await operation("mcp-connections.revoke", { clientId: "client-2", confirm: true }, ada)).status).toBe(404)
    expect((await operation("mcp-connections.revoke", { clientId: "client-1", confirm: true }, ada)).body.output).toEqual({ revoked: "client-1" })
    expect((await operation("mcp-connections.list", {}, ada)).body.output.connections).toEqual([])
    for (const table of ["oauth_consent", "oauth_access_token"]) expect(await rows(`select id from ${table} where client_id = ?`, ["client-1"])).toEqual([])
    expect(await rows("select id from oauth_consent where client_id = ?", ["client-2"])).toHaveLength(1)
  })

  it("renames the account of the person only", async () => {
    const { rows } = await setup()
    const renamed = await operation("account.update", { name: "  Ada   Lovelace " }, asSession("u-ada", "t-ada"))
    expect(renamed.body.output).toEqual({ user: { email: "ada@example.com", id: "u-ada", name: "Ada Lovelace" } })
    expect((await rows("select name from user where id = 'u-bob'"))[0]!.name).toBe("Bob")
    expect((await operation("account.update", { name: "   " }, asSession("u-ada", "t-ada"))).status).toBe(400)
  })

  it("refuses an account update from another origin before changing the name", async () => {
    const { rows } = await setup()
    const refused = await operation("account.update", { name: "Other name" }, { cookie: "session=ada", origin: "https://sibling.console.test" })
    expect(refused).toMatchObject({ body: { failure: { code: "CONSOLE_OPERATION_ORIGIN_FORBIDDEN" } }, status: 403 })
    expect((await rows("select name from user where id = 'u-ada'"))[0]!.name).toBe("Ada")
  })
})

describe("Console API keys on /mcp/account", () => {
  const tools = loadConsoleMcpTools()

  async function setupMcp() {
    const context = await setup()
    const { auth } = createMcpOAuthHarness(context.db, consoleOrigin, `${consoleOrigin}/mcp/account`)
    const server = createMcpHandler({ hooks: mcpHooks, name: "ViteHub", publicRoute: "/mcp", route: "/mcp/account", tools, verify: request => verifyMcpRequest(request, { auth }) })
    const call = (key: string, name: string, args: Record<string, unknown> = {}) =>
      callMcpJsonRpc<{ result: Record<string, unknown> }>(server, `${consoleOrigin}/mcp/account`, "tools/call", { arguments: args, name }, key)
    return { ...context, call }
  }
  const refusal = (code: string) => ({ content: [{ text: expect.stringContaining(code) }], isError: true })

  it("signs in without a browser and reaches only the apps of the key", async () => {
    const { call, link, makeKey } = await setupMcp()
    const [allowed, other] = [await link("t-ada", "https://key-allowed.example.com"), await link("t-ada", "https://key-other.example.com")]
    const { apiKey, key } = await makeKey({ projectIds: [allowed.id] })
    const whoami = (await call(key, "whoami")).body!.result.structuredContent
    expect(whoami).toMatchObject({ key: { accountWide: false, id: apiKey.id }, projectIds: [allowed.id], team: { id: "t-ada" }, user: { id: "u-ada" } })
    expect(whoami).not.toHaveProperty("scopes")
    const listed = (await call(key, "list_apps")).body!.result.structuredContent as { apps: Array<{ id: string }> }
    expect(listed.apps.map(app => app.id)).toEqual([allowed.id])
    expect((await call(key, "read_operation", { id: other.id, operation: "kv.list" })).body!.result).toMatchObject(refusal("CONSOLE_PROJECT_NOT_FOUND"))
    expect((await call(key, "list_apps", { team: "t-bob" })).body!.result).toMatchObject(refusal("CONSOLE_TEAM_REQUIRED"))
  })

  it("lets only an account-wide key make another key", async () => {
    const { call, makeKey } = await setupMcp()
    const make = { confirm: true, name: "Next", team: "t-ada" }
    expect((await call((await makeKey()).key, "create_api_key", make)).body!.result).toMatchObject(refusal("CONSOLE_API_KEY_FORBIDDEN"))
    expect((await call((await makeKey({ accountWide: true })).key, "create_api_key", make)).body!.result.isError).toBe(false)
  })

  it("answers 401 to an unknown, a revoked, and an expired key", async () => {
    const { call, db, makeKey } = await setupMcp()
    const revoked = await makeKey()
    expect((await call(revoked.key, "whoami")).response.status).toBe(200)
    await revokeConsoleApiKey(db, "u-ada", revoked.apiKey.id)
    const expired = await createConsoleApiKey(db, { days: 1, name: "Old", teamId: "t-ada", userId: "u-ada" }, Date.now() - 2 * 24 * 60 * 60 * 1000)
    for (const key of ["vhk_unknown", revoked.key, expired!.key]) {
      const { response } = await call(key, "whoami")
      expect(response.status).toBe(401)
      expect(response.headers.get("www-authenticate")).toContain("invalid_token")
    }
  })

  it("refuses the key of a person who no longer passes the member check", async () => {
    const { call, makeKey } = await setupMcp()
    const { key } = await makeKey()
    state.checkAuthMember.mockResolvedValue([{ code: "AUTH_NOT_MEMBER", why: "Not a member." }, undefined])
    await expect(call(key, "whoami")).rejects.toMatchObject({ message: "Not a member.", status: 403 })
    expect(state.checkAuthMember).toHaveBeenCalledWith("u-ada", expect.any(Request))
  })
})

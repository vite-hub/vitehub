import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { consoleOrigin, consoleTestSecret, openConsoleDatabase } from "./support/database.ts"

import type { ConsoleApiKeyCaller } from "../src/api-keys.ts"

const state = vi.hoisted(() => ({ db: undefined as unknown }))

vi.mock("vite-hub/database", () => ({ useDatabase: () => ({ db: state.db }) }))

const { createConsoleApiKey, verifyConsoleApiKey } = await import("../src/api-keys.ts")
const { createConsoleProjectStore, moveConsoleProject } = await import("../src/projects.ts")
const { runConsoleOperation } = await import("../server/console-operations/index.ts")

beforeEach(() => vi.stubEnv("VITEHUB_CONSOLE_SECRET", consoleTestSecret))
afterEach(() => vi.unstubAllEnvs())

async function setup() {
  const { client, db, rows } = await openConsoleDatabase({
    seed: {
      users: [["u-ada", "Ada"], ["u-bob", "Bob"]],
      teams: [["t-old", "T-OLD", "t-old"], ["t-new", "T-NEW", "t-new"], ["t-member", "T-MEMBER", "t-member"]],
      members: [["m1", "t-old", "u-ada", "owner"], ["m2", "t-new", "u-ada", "admin"], ["m3", "t-member", "u-ada", "member"], ["m4", "t-old", "u-bob", "member"]],
    },
  })
  state.db = db
  const old = createConsoleProjectStore(db, consoleTestSecret, "t-old")
  const app = (await old.create({ createdBy: "u-ada", url: "https://app.example.com" }))!
  const other = (await old.create({ createdBy: "u-ada", url: "https://other.example.com" }))!
  const key = async (userId: string, projectIds: string[]) => (await createConsoleApiKey(db, { name: "CI", projectIds, teamId: "t-old", userId }))!.apiKey.id
  const run = (name: string, input: Record<string, unknown>, userId = "u-ada") =>
    runConsoleOperation(name, input, { identity: { user: { id: userId }, team: "t-old" }, request: new Request(consoleOrigin), surface: "cli" })
  const keyLinks = async (id: string) => (await rows("select project_id from console_api_key_projects where key_id = ? order by project_id", [id])).map(row => row.project_id)
  return { app, client, db, key, keyLinks, old, other, rows, run }
}

describe("apps.rename", () => {
  it("renames for an owner, removes the label with an empty one, and refuses a member", async () => {
    const { app, run } = await setup()
    await expect(run("apps.rename", { id: app.id, label: " Docs " })).resolves.toMatchObject({ app: { id: app.id, label: "Docs" } })
    await expect(run("apps.rename", { id: app.id, label: "" })).resolves.toMatchObject({ app: { label: null } })
    await expect(run("apps.rename", { id: app.id, label: "Nope" }, "u-bob")).rejects.toMatchObject({ code: "CONSOLE_PROJECT_FORBIDDEN", status: 403 })
    await expect(run("apps.rename", { id: "missing", label: "x" })).rejects.toMatchObject({ code: "CONSOLE_PROJECT_NOT_FOUND", status: 404 })
  })
})

describe("apps.move", () => {
  it("moves an app to a team where the caller is admin, by id or slug, and keeps its key", async () => {
    const { app, rows, run } = await setup()
    const moved = await run("apps.move", { confirm: true, id: app.id, to: "t-new" })
    expect(moved).toMatchObject({ app: { id: app.id, publicKey: app.publicKey, teamId: "t-new" }, from: { id: "t-old" }, to: { id: "t-new" } })
    expect(await rows(`select team_id, key_sealed from console_projects where id = '${app.id}'`)).toMatchObject([{ team_id: "t-new" }])
    await expect(run("apps.list", { team: "t-new" })).resolves.toMatchObject({ apps: [{ id: app.id }] })
    await expect(run("apps.list", {})).resolves.toMatchObject({ apps: [{ url: "https://other.example.com" }] })
    await expect(run("apps.move", { confirm: true, id: app.id, team: "t-new", to: "t-old" })).resolves.toMatchObject({ to: { id: "t-old" } })
  })

  it("refuses when the caller is only a member of the target, or not in it, and changes nothing", async () => {
    const { app, rows, run } = await setup()
    await expect(run("apps.move", { confirm: true, id: app.id, to: "t-member" })).rejects.toMatchObject({ code: "CONSOLE_PROJECT_FORBIDDEN", status: 403 })
    await expect(run("apps.move", { confirm: true, id: app.id, to: "t-unknown" })).rejects.toMatchObject({ code: "CONSOLE_TEAM_REQUIRED", status: 403 })
    await expect(run("apps.move", { confirm: true, id: app.id, to: "t-new" }, "u-bob")).rejects.toMatchObject({ status: 403 })
    await expect(run("apps.move", { confirm: true, id: app.id, to: "t-old" })).rejects.toMatchObject({ code: "CONSOLE_PROJECT_INVALID", status: 400 })
    await expect(run("apps.move", { confirm: true, id: "missing", to: "t-new" })).rejects.toMatchObject({ code: "CONSOLE_PROJECT_NOT_FOUND", status: 404 })
    await expect(run("apps.move", { id: app.id, to: "t-new" })).rejects.toThrow()
    expect(await rows(`select team_id from console_projects where id = '${app.id}'`)).toMatchObject([{ team_id: "t-old" }])
  })

  it("answers 409 when the target team already linked the URL", async () => {
    const { app, db, rows, run } = await setup()
    await createConsoleProjectStore(db, consoleTestSecret, "t-new").create({ createdBy: "u-ada", url: app.url })
    await expect(run("apps.move", { confirm: true, id: app.id, to: "t-new" })).rejects.toMatchObject({ code: "CONSOLE_PROJECT_EXISTS", message: expect.stringContaining(app.url), status: 409 })
    expect(await rows(`select team_id from console_projects where id = '${app.id}'`)).toMatchObject([{ team_id: "t-old" }])
  })

  it("takes the app out of the API keys of the old team and revokes a key that named only the app", async () => {
    const { app, key, keyLinks, other, rows, run } = await setup()
    const shared = await key("u-ada", [app.id, other.id])
    const only = await key("u-bob", [app.id])
    const unrelated = await key("u-ada", [other.id])
    await expect(run("apps.move", { confirm: true, id: app.id, to: "t-new" })).resolves.toMatchObject({ revokedKeys: 1 })
    const left = await rows("select id, all_projects from console_api_keys")
    expect(await keyLinks(shared)).toEqual([other.id])
    expect(await keyLinks(unrelated)).toEqual([other.id])
    expect(left.map(row => row.id)).not.toContain(only)
    expect(left.every(row => row.all_projects === 0)).toBe(true)
  })

  it("leaves a key with no app, not with every app, when its only app is deleted forever", async () => {
    const { app, db, old } = await setup()
    const { key } = (await createConsoleApiKey(db, { name: "CI", projectIds: [app.id], teamId: "t-old", userId: "u-ada" }))!
    const reach = async (): Promise<ConsoleApiKeyCaller["projectIds"] | undefined> => (await verifyConsoleApiKey(db, key))?.projectIds
    await old.archive(app.id, "u-ada")
    expect(await reach()).toEqual([app.id])
    await old.purge(app.id)
    expect(await reach()).toEqual([])
  })

  it("takes the app and its section limits out of the waiting invitations of the old team", async () => {
    const { app, other, rows, run } = await setup()
    await run("invitations.create", { email: "cy@example.com", projectIds: [app.id, other.id], projectSections: { [app.id]: ["site"] } })
    await run("apps.move", { confirm: true, id: app.id, to: "t-new" })
    expect(await rows("select project_id, sections from console_invitation_projects")).toMatchObject([{ project_id: other.id, sections: null }])
    await expect(run("invitations.list", {})).resolves.toMatchObject({ invitations: [{ access: "apps", projectIds: [other.id] }] })
  })

  it("takes the app out of the member app lists of the old team, and moving it back gives no access again", async () => {
    const { app, other, rows, run } = await setup()
    const listOf = async () => (await rows("select project_id from console_member_projects where member_id = 'm4'")).map(row => row.project_id)
    const bobApps = async () => ((await run("apps.list", {}, "u-bob")) as { apps: { id: string }[] }).apps.map(found => found.id)
    await run("members.update", { id: "m4", projectIds: [app.id, other.id] })
    await run("apps.move", { confirm: true, id: app.id, to: "t-new" })
    expect(await listOf()).toEqual([other.id])
    await run("members.update", { id: "m4", projectIds: [other.id] })
    await run("apps.move", { confirm: true, id: other.id, to: "t-new" })
    expect(await listOf()).toEqual([])
    await run("apps.move", { confirm: true, id: app.id, team: "t-new", to: "t-old" })
    expect(await bobApps()).toEqual([])
  })

  it("updates and revokes scoped API keys in one batch and keeps unscoped keys and keys of other apps", async () => {
    const { app, client, db, key, keyLinks, other, rows } = await setup()
    const third = (await createConsoleProjectStore(db, consoleTestSecret, "t-old").create({ createdBy: "u-ada", url: "https://third.example.com" }))!
    const singleIds = await Promise.all(Array.from({ length: 5 }, () => key("u-ada", [app.id])))
    const duplicateOnly = await key("u-bob", [app.id, app.id])
    const multi = await key("u-ada", [other.id, app.id, third.id])
    const unscoped = (await createConsoleApiKey(db, { name: "All", teamId: "t-old", userId: "u-ada" }))!.apiKey.id
    const unrelated = await key("u-ada", [other.id])
    const otherTeamKey = (await createConsoleApiKey(db, { name: "Target", projectIds: [app.id], teamId: "t-new", userId: "u-ada" }))!.apiKey
    expect(otherTeamKey.projectIds).toEqual([])

    const statementSql = (stmt: string | { sql: string } | [string, ...unknown[]]) => typeof stmt === "string" ? stmt : Array.isArray(stmt) ? stmt[0] : stmt.sql
    const executed: string[] = []
    const origExecute = client.execute.bind(client)
    const origBatch = client.batch.bind(client)
    vi.spyOn(client, "execute").mockImplementation((stmt) => {
      executed.push(statementSql(stmt))
      return origExecute(stmt)
    })
    vi.spyOn(client, "batch").mockImplementation((stmts, mode) => {
      executed.push(`BATCH:${stmts.map(statementSql).join(";")}`)
      return origBatch(stmts, mode)
    })

    const moved = await moveConsoleProject(db, app.id, "t-old", "t-new")
    expect(moved).toMatchObject({ project: { id: app.id, teamId: "t-new" }, revokedKeys: singleIds.length + 1 })
    expect(executed.filter(sql => /console_api_keys|console_\w+_projects/.test(sql))).toHaveLength(1)

    const left = new Map((await rows("select id, all_projects from console_api_keys")).map(row => [String(row.id), row.all_projects]))
    for (const id of [...singleIds, duplicateOnly]) expect(left.has(id)).toBe(false)
    expect(left.get(unscoped)).toBe(1)
    expect(await keyLinks(unscoped)).toEqual([])
    expect(await keyLinks(multi)).toEqual([other.id, third.id].sort())
    expect(await keyLinks(unrelated)).toEqual([other.id])
    expect(left.get(otherTeamKey.id)).toBe(0)
    expect(await keyLinks(otherTeamKey.id)).toEqual([])
  })
})

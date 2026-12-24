import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { consoleOrigin, consoleTestSecret, openConsoleDatabase } from "./support/database.ts"

const state = vi.hoisted(() => ({ db: undefined as unknown }))

vi.mock("vite-hub/database", () => ({ useDatabase: () => ({ db: state.db }) }))

const { createConsoleApiKey } = await import("../src/api-keys.ts")
const { createConsoleProjectStore } = await import("../src/projects.ts")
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
  return { app, client, db, key, other, rows, run }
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
    const { app, key, other, rows, run } = await setup()
    const shared = await key("u-ada", [app.id, other.id])
    const only = await key("u-bob", [app.id])
    const unrelated = await key("u-ada", [other.id])
    await expect(run("apps.move", { confirm: true, id: app.id, to: "t-new" })).resolves.toMatchObject({ revokedKeys: 1 })
    const left = await rows("select id, project_ids from console_api_keys")
    expect(left.find(row => row.id === shared)?.project_ids).toBe(JSON.stringify([other.id]))
    expect(left.find(row => row.id === unrelated)?.project_ids).toBe(JSON.stringify([other.id]))
    expect(left.map(row => row.id)).not.toContain(only)
    expect(left.every(row => row.project_ids !== "[]" && row.project_ids !== null)).toBe(true)
  })

  it("takes the app out of the member app lists of the old team, and moving it back gives no access again", async () => {
    const { app, other, rows, run } = await setup()
    const listOf = async () => (await rows("select project_ids from console_member_apps where member_id = 'm4'"))[0]?.project_ids
    const bobApps = async () => ((await run("apps.list", {}, "u-bob")) as { apps: { id: string }[] }).apps.map(found => found.id)
    await run("members.update", { id: "m4", projectIds: [app.id, other.id] })
    await run("apps.move", { confirm: true, id: app.id, to: "t-new" })
    expect(await listOf()).toBe(JSON.stringify([other.id]))
    await run("members.update", { id: "m4", projectIds: [other.id] })
    await run("apps.move", { confirm: true, id: other.id, to: "t-new" })
    expect(await listOf()).toBe("[]")
    await run("apps.move", { confirm: true, id: app.id, team: "t-new", to: "t-old" })
    expect(await bobApps()).toEqual([])
  })
})

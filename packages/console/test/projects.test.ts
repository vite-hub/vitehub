import { createClient } from "@libsql/client"
import { drizzle } from "drizzle-orm/libsql"
import { describe, expect, it, vi } from "vitest"

import { readConsolePublicKeys, signConsoleRequest, verifyConsoleSignature } from "@vite-hub/internal/console-signature"

import { createConsoleProjectStore, scopeConsoleProjectStore } from "../src/projects.ts"
import { linkProject, renameProject } from "../server/utils/console.ts"

import type { ConsoleTeamCaller } from "../server/utils/console.ts"

vi.mock("vite-hub/database", () => ({ useDatabase: () => ({}) }))

const secret = "s".repeat(64)
const table = "CREATE TABLE `console_projects` (`id` text PRIMARY KEY NOT NULL, `team_id` text NOT NULL, `url` text NOT NULL, `label` text, `key_sealed` text NOT NULL, `public_key` text NOT NULL, `created_by` text NOT NULL, `created_at` integer NOT NULL, `archived_at` integer, `archived_by` text, UNIQUE (`team_id`, `url`))"

async function database() {
  const client = createClient({ url: ":memory:" })
  await client.execute(table)
  await client.execute("CREATE TABLE `member` (`id` text PRIMARY KEY, `organization_id` text NOT NULL)")
  await client.execute("CREATE TABLE `user` (`id` text PRIMARY KEY, `name` text NOT NULL)")
  await client.execute("INSERT INTO `user` VALUES ('u', 'Ada')")
  await client.execute("CREATE TABLE `console_member_apps` (`member_id` text PRIMARY KEY, `project_ids` text NOT NULL, `project_sections` text, FOREIGN KEY (`member_id`) REFERENCES `member`(`id`) ON DELETE CASCADE)")
  return { client, db: drizzle({ client }) }
}

describe("project store", () => {
  it("links a project with a new key pair and keeps only the sealed private key and the public key", async () => {
    const { client, db } = await database()
    const store = createConsoleProjectStore(db, secret, "team-1")
    const project = await store.create({ createdBy: "user-1", label: " Docs ", url: "https://app.example.com" })
    expect(project).toMatchObject({ createdBy: "user-1", label: "Docs", teamId: "team-1", url: "https://app.example.com" })
    expect(project!.keyVariable).toBe(`VITEHUB_CONSOLE_KEY_CONSOLE_${project!.id.replace(/-/g, "").slice(0, 8).toUpperCase()}`)
    expect(project!.publicKey).toMatch(/^[\w-]{43}$/)
    const target = await store.target(project!.id)
    expect(target?.key.name).toBe(project!.keyVariable.slice("VITEHUB_CONSOLE_KEY_".length))
    const { rows } = await client.execute("SELECT key_sealed FROM console_projects")
    expect(String(rows[0]?.key_sealed)).not.toContain(target!.key.privateKey)
    const url = "https://app.example.com/_vitehub/rpc/kv.list"
    const headers = new Headers(await signConsoleRequest({ body: "{}", caller: { via: "cli" }, key: target!.key, method: "POST", url }))
    const keys = readConsolePublicKeys({ [project!.keyVariable]: project!.publicKey })
    if (!(keys instanceof Map)) throw new Error(keys.message)
    await expect(verifyConsoleSignature({ headers, keys, method: "POST", origin: "https://app.example.com", url })).resolves.toMatchObject({ key: target!.key.name, ok: true })
    await expect(store.list()).resolves.toEqual([project])
    await expect(store.get(project!.id)).resolves.toEqual(project)
  })

  it("shows each team only its own projects", async () => {
    const { db } = await database()
    const first = createConsoleProjectStore(db, secret, "team-1")
    const second = createConsoleProjectStore(db, secret, "team-2")
    const project = await first.create({ createdBy: "u", url: "https://app.example.com" })
    const other = await second.create({ createdBy: "v", url: "https://app.example.com" })
    expect(other?.publicKey).not.toBe(project?.publicKey)
    expect(other?.keyVariable).not.toBe(project?.keyVariable)
    await expect(second.list()).resolves.toEqual([other])
    await expect(second.get(project!.id)).resolves.toBeUndefined()
    await expect(second.target(project!.id)).resolves.toBeUndefined()
    await expect(second.archive(project!.id, "v")).resolves.toBeUndefined()
    await expect(second.purge(project!.id)).resolves.toBe(false)
    await expect(first.list()).resolves.toEqual([project])
  })

  it("does not link the same URL twice", async () => {
    const { db } = await database()
    const store = createConsoleProjectStore(db, secret, "team-1")
    await store.create({ createdBy: "u", url: "https://app.example.com" })
    await expect(store.create({ createdBy: "u", url: "https://app.example.com" })).resolves.toBeUndefined()
  })

  it("registers a static site for Hosted Comments without a signing key", async () => {
    const { client, db } = await database()
    const projects = createConsoleProjectStore(db, secret, "team-1")
    const caller: ConsoleTeamCaller = { projects, roles: ["owner"], teamId: "team-1", user: { id: "u", name: "Ada" } }
    const site = { kind: "site", url: "https://docs.example.com/handbook" }
    const response = await linkProject(caller, site)
    expect(response.status).toBe(201)
    const [project] = await projects.list()
    expect(project).toMatchObject({ url: site.url, keyVariable: null, publicKey: null })
    await expect(projects.target(project!.id)).resolves.toBeUndefined()
    expect((await client.execute("SELECT key_sealed, public_key FROM console_projects")).rows).toEqual([{ key_sealed: "", public_key: "" }])
    const again = await linkProject({ ...caller, projects: createConsoleProjectStore(db, "x".repeat(64), "team-1") }, site)
    expect(again.status).toBe(200)
    await expect(again.json()).resolves.toEqual({ project })
    const asApp = await linkProject(caller, { url: site.url })
    expect(asApp.status).toBe(409)
    await expect(asApp.json()).resolves.toMatchObject({ code: "CONSOLE_PROJECT_EXISTS", message: expect.stringContaining(`Move project ${project!.id} to Trash and delete it forever there to link it as a ViteHub app.`) })
    expect((await linkProject({ ...caller, roles: ["member"] }, site)).status).toBe(403)
  })

  it("tells the owner of a private app URL to link a public URL, and that only a self-hosted Console takes private ones", async () => {
    const { db } = await database()
    const caller: ConsoleTeamCaller = { projects: createConsoleProjectStore(db, secret, "team-1"), roles: ["owner"], teamId: "team-1", user: { id: "u", name: "Ada" } }
    const local = await linkProject(caller, { url: "http://localhost:4742" })
    expect(local.status).toBe(400)
    const problem = await local.json() as { code: string, fix: string, message: string }
    expect(problem).toMatchObject({ code: "CONSOLE_PROJECT_URL_PRIVATE", message: expect.stringContaining("localhost is a private address") })
    expect(problem.fix).toMatch(/deploy the app, or expose it through a tunnel/)
    expect(problem.fix).toContain("add only the tunnel hostname to Vite's `server.allowedHosts`")
    expect(problem.fix).toContain("set `vitehub({ publicUrl })` to the public origin, without the mount path")
    expect(problem.fix).toContain("Keep the mount path in the URL you link")
    expect(problem.fix).toMatch(/Only a Console that you run yourself.*VITEHUB_CONSOLE_ALLOW_PRIVATE=true/)
    expect(problem.message).not.toContain("VITEHUB_CONSOLE_ALLOW_PRIVATE")
    const typo = await linkProject(caller, { url: "not a url" })
    await expect(typo.json()).resolves.toMatchObject({ code: "CONSOLE_PROJECT_URL_INVALID", fix: expect.stringContaining("https://app.example.com") })
  })

  it("links the same URL again with the same project and key", async () => {
    const { db } = await database()
    const projects = createConsoleProjectStore(db, secret, "team-1")
    const caller: ConsoleTeamCaller = { projects, roles: ["admin"], teamId: "team-1", user: { id: "u", name: "Ada" } }
    const first = await linkProject(caller, { url: "https://app.example.com" })
    expect(first.status).toBe(201)
    const { project } = await first.json() as { project: { id: string, publicKey: string } }
    const again = await linkProject(caller, { label: "Other", url: "https://app.example.com/" })
    expect(again.status).toBe(200)
    await expect(again.json()).resolves.toEqual({ project })
    await expect(projects.list()).resolves.toHaveLength(1)
    const asSite = await linkProject(caller, { kind: "site", url: "https://app.example.com" })
    expect(asSite.status).toBe(409)
    await expect(asSite.json()).resolves.toMatchObject({ code: "CONSOLE_PROJECT_EXISTS", message: expect.stringContaining(`Move project ${project.id} to Trash and delete it forever there to register it as a site.`) })
  })

  it("returns a conflict when the Console cannot open the existing app's key", async () => {
    const { db } = await database()
    const projects = createConsoleProjectStore(db, secret, "team-1")
    const caller: ConsoleTeamCaller = { projects, roles: ["admin"], teamId: "team-1", user: { id: "user-1", name: "Ada" } }
    const input = { url: "https://app.example.com" }
    expect((await linkProject(caller, input)).status).toBe(201)
    const [project] = await projects.list()
    if (!project) throw new Error("Expected a linked project")

    const changed = createConsoleProjectStore(db, "x".repeat(64), "team-1")
    await expect(changed.target(project.id)).resolves.toBeUndefined()
    const retry = await linkProject({ ...caller, projects: changed }, input)
    expect(retry.status).toBe(409)
    await expect(retry.json()).resolves.toMatchObject({
      code: "CONSOLE_PROJECT_EXISTS",
      message: expect.stringContaining(`project ${project.id}`),
    })
    await expect(projects.list()).resolves.toEqual([project])
  })

  it("gives no key when the secret changed", async () => {
    const { db } = await database()
    const project = await createConsoleProjectStore(db, secret, "team-1").create({ createdBy: "u", url: "https://app.example.com" })
    await expect(createConsoleProjectStore(db, "t".repeat(64), "team-1").target(project!.id)).resolves.toBeUndefined()
  })

  it("keeps a project in Trash out of every read, and returns it with the same key after a restore", async () => {
    const { db } = await database()
    const store = createConsoleProjectStore(db, secret, "team-1")
    const project = await store.create({ createdBy: "u", url: "https://app.example.com" })
    const key = (await store.target(project!.id))!.key
    await expect(store.archive(project!.id, "u")).resolves.toEqual(project)
    await expect(store.archive(project!.id, "u")).resolves.toBeUndefined()
    await expect(store.list()).resolves.toEqual([])
    await expect(store.get(project!.id)).resolves.toBeUndefined()
    await expect(store.target(project!.id)).resolves.toBeUndefined()
    await expect(store.rename(project!.id, "Hidden")).resolves.toBeUndefined()
    await expect(store.archived()).resolves.toEqual([{ ...project, archivedAt: expect.any(Number), archivedBy: { id: "u", name: "Ada" } }])
    await expect(createConsoleProjectStore(db, secret, "team-2").archived()).resolves.toEqual([])
    await expect(createConsoleProjectStore(db, secret, "team-2").restore(project!.id)).resolves.toBeUndefined()
    await expect(store.restore(project!.id)).resolves.toEqual(project)
    await expect(store.restore(project!.id)).resolves.toBeUndefined()
    await expect(store.list()).resolves.toEqual([project])
    await expect(store.archived()).resolves.toEqual([])
    expect((await store.target(project!.id))!.key).toEqual(key)
  })

  it("deletes a project forever only from Trash", async () => {
    const { client, db } = await database()
    const store = createConsoleProjectStore(db, secret, "team-1")
    const project = await store.create({ createdBy: "u", url: "https://app.example.com" })
    await expect(store.purge(project!.id)).resolves.toBe(false)
    await expect(store.list()).resolves.toEqual([project])
    await store.archive(project!.id, "u")
    await expect(store.purge(project!.id)).resolves.toBe(true)
    await expect(store.purge(project!.id)).resolves.toBe(false)
    await expect(store.archived()).resolves.toEqual([])
    expect((await client.execute("SELECT id FROM console_projects")).rows).toEqual([])
  })

  it("refuses to link a URL that is in the Trash of the team, and links it again after a restore or a permanent deletion", async () => {
    const { db } = await database()
    const projects = createConsoleProjectStore(db, secret, "team-1")
    const caller: ConsoleTeamCaller = { projects, roles: ["owner"], teamId: "team-1", user: { id: "u", name: "Ada" } }
    const input = { url: "https://app.example.com" }
    const { project } = await (await linkProject(caller, input)).json() as { project: { id: string } }
    await projects.archive(project.id, "u")
    for (const body of [input, { kind: "site", url: input.url }]) {
      const refused = await linkProject(caller, body)
      expect(refused.status).toBe(409)
      await expect(refused.json()).resolves.toMatchObject({ code: "CONSOLE_PROJECT_IN_TRASH", fix: expect.stringContaining("Trash") })
    }
    expect((await linkProject({ ...caller, projects: createConsoleProjectStore(db, secret, "team-2"), teamId: "team-2" }, input)).status).toBe(201)
    await projects.restore(project.id)
    const again = await linkProject(caller, input)
    expect(again.status).toBe(200)
    await expect(again.json()).resolves.toMatchObject({ project: { id: project.id } })
    await projects.archive(project.id, "u")
    await projects.purge(project.id)
    const fresh = await linkProject(caller, input)
    expect(fresh.status).toBe(201)
    await expect(fresh.json()).resolves.not.toMatchObject({ project: { id: project.id } })
  })

  it("renames a project of the team, and an empty label removes the label", async () => {
    const { db } = await database()
    const store = createConsoleProjectStore(db, secret, "team-1")
    const project = await store.create({ createdBy: "u", label: "vitehub-calories", url: "https://app.example.com" })
    await expect(store.rename(project!.id, " Calories ")).resolves.toEqual({ ...project, label: "Calories" })
    await expect(store.get(project!.id)).resolves.toMatchObject({ label: "Calories", publicKey: project!.publicKey })
    await expect(store.rename(project!.id, " ")).resolves.toMatchObject({ label: null })
    await expect(store.rename(project!.id, null)).resolves.toMatchObject({ label: null })
    const scoped = scopeConsoleProjectStore(store, [project!.id])
    await expect(scoped.rename(project!.id, "Scoped")).resolves.toMatchObject({ label: "Scoped" })
    await expect(scopeConsoleProjectStore(store, []).rename(project!.id, "Hidden")).resolves.toBeUndefined()
    await expect(createConsoleProjectStore(db, secret, "team-2").rename(project!.id, "Mine")).resolves.toBeUndefined()
    await expect(store.get(project!.id)).resolves.toMatchObject({ label: "Scoped" })
  })
})

describe("renameProject()", () => {
  async function caller(roles: string[]): Promise<{ caller: ConsoleTeamCaller, id: string }> {
    const { db } = await database()
    const projects = createConsoleProjectStore(db, secret, "team-1")
    const project = await projects.create({ createdBy: "u", url: "https://app.example.com" })
    return { caller: { projects, roles, teamId: "team-1", user: { email: "ada@example.com", id: "ada", name: "Ada" } }, id: project!.id }
  }

  it("lets owners and admins rename, and answers the renamed project", async () => {
    for (const role of ["owner", "admin"]) {
      const { caller: admin, id } = await caller([role])
      const response = await renameProject(admin, id, { label: "Calories" })
      expect(response.status).toBe(200)
      await expect(response.json()).resolves.toMatchObject({ project: { id, label: "Calories" } })
    }
  })

  it("refuses members, a label that is not text, and a project of another team", async () => {
    const { caller: member, id } = await caller(["member"])
    const forbidden = await renameProject(member, id, { label: "Calories" })
    expect(forbidden.status).toBe(403)
    await expect(member.projects.get(id)).resolves.toMatchObject({ label: null })

    const { caller: owner, id: owned } = await caller(["owner"])
    for (const body of [undefined, {}, { label: 3 }]) {
      const invalid = await renameProject(owner, owned, body)
      expect(invalid.status).toBe(400)
      await expect(invalid.json()).resolves.toMatchObject({ code: "CONSOLE_PROJECT_INVALID" })
    }
    const missing = await renameProject(owner, "not-a-project", { label: "Calories" })
    expect(missing.status).toBe(404)
  })
})

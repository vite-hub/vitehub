import { fileURLToPath } from "node:url"

import { createClient } from "@libsql/client"
import { drizzle } from "drizzle-orm/libsql"
import { migrate } from "drizzle-orm/libsql/migrator"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { consoleOperations } from "@vite-hub/internal/console-operations"
import { operationRpcRequest, operationRpcResponse } from "../../internal/test-utils/operation-rpc.ts"

import type { ConsoleDatabase } from "../src/projects.ts"

const state = vi.hoisted(() => ({ db: undefined as unknown }))

vi.mock("vite-hub/database", () => ({ useDatabase: () => ({ db: state.db }) }))
vi.mock("vite-hub/auth/server", () => ({
  checkAuthMember: async () => [undefined, undefined],
  withAnonymousAuthorization: () => async () => new Response(null, { status: 401 }),
  withAuthorization: () => async () => new Response(null, { status: 401 }),
}))

const { consoleCallerUser } = await import("../server/utils/console.ts")
const { runConsoleOperation } = await import("../server/console-operations/index.ts")
const { createConsoleProjectStore } = await import("../src/projects.ts")

const consoleSecret = "c".repeat(64)
const origin = "https://console.test"
const canary = "canary-value-7f3a9c"
const roles = ["comments-read", "comments-write"].map(id => ({ id, label: id }))
const clients: ReturnType<typeof createClient>[] = []

function stubApp(deniedSurface?: "cli" | "mcp") {
  vi.stubGlobal("fetch", vi.fn(async (_target: Request | string | URL, init?: RequestInit) => {
    const body: unknown = JSON.parse(init?.body instanceof ArrayBuffer ? new TextDecoder().decode(init.body) : String(init?.body ?? "{}"))
    const { operation } = operationRpcRequest(body)
    const headers = new Headers(init?.headers)
    const caller: unknown = JSON.parse(Buffer.from(headers.get("x-vitehub-caller") ?? "", "base64url").toString())
    if (deniedSurface && operation === "site.access" && caller instanceof Object && Reflect.get(caller, "surface") === deniedSurface) {
      return operationRpcResponse(body, { code: "CONSOLE_ACCESS_DENIED", message: "This surface is not allowed.", ok: false, status: 403 })
    }
    return operationRpcResponse(body, { ok: true, value: operation === "project.get" ? { reference: [] } : { write: true, roles } })
  }))
}

beforeEach(() => {
  vi.stubEnv("VITEHUB_CONSOLE_SECRET", consoleSecret)
  vi.stubEnv("VITEHUB_CONSOLE_ENV_VALUES", "1")
  vi.stubEnv("VITEHUB_CONSOLE_ENV_KEY", "e".repeat(64))
  stubApp()
})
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
  for (const [id, name] of [["u-ada", "Ada"], ["u-bob", "Bob"]]) {
    await client.execute({ sql: "insert into user (id, name, email, email_verified, created_at, updated_at) values (?, ?, ?, 0, ?, ?)", args: [id!, name!, `${name!.toLowerCase()}@example.com`, now, now] })
  }
  await client.execute({ sql: "insert into organization (id, name, slug, created_at) values (?, ?, ?, ?)", args: ["t-ada", "Ada's team", "t-ada", now] })
  for (const [id, user, role] of [["m1", "u-ada", "owner"], ["m2", "u-bob", "member"]]) {
    await client.execute({ sql: "insert into member (id, organization_id, user_id, role, created_at) values (?, ?, ?, ?, ?)", args: [id!, "t-ada", user!, role!, now] })
  }
  const app = (await createConsoleProjectStore(db as ConsoleDatabase, consoleSecret, "t-ada").create({ url: "https://app.example.com", createdBy: "u-ada" }))!
  const request = new Request(`${origin}/api/operations`)
  const as = (id: string, name: string) => (operation: string, input: Record<string, unknown> = {}, surface: "cli" | "console" | "mcp" = "mcp") =>
    runConsoleOperation(operation, { id: app.id, ...input }, { identity: { team: "t-ada", user: consoleCallerUser({ email: `${name.toLowerCase()}@example.com`, id, name }) }, request, surface })
  return { projectId: app.id, ada: as("u-ada", "Ada"), bob: as("u-bob", "Bob") }
}

describe("app env operations", () => {
  it("lets an owner set, list, reveal, and delete a value, and keeps values out of the list", async () => {
    const { ada } = await setup()
    await expect(ada("app-env.set", { name: "API_TOKEN", value: canary })).resolves.toMatchObject({ stage: "production", variable: { name: "API_TOKEN" } })
    const listed = await ada("app-env.list")
    expect(listed).toMatchObject({ canReveal: true, variables: [{ name: "API_TOKEN" }] })
    expect(JSON.stringify(listed)).not.toContain(canary)
    await expect(ada("app-env.reveal", { names: ["API_TOKEN"] }, "cli")).resolves.toEqual({ stage: "production", values: { API_TOKEN: canary } })
    await expect(ada("app-env.delete", { confirm: true, name: "API_TOKEN" })).resolves.toEqual({ deleted: "API_TOKEN", stage: "production" })
    await expect(ada("app-env.delete", { confirm: true, name: "API_TOKEN" })).rejects.toMatchObject({ code: "CONSOLE_ENV_NOT_FOUND", status: 404 })
  })

  it("lets a member read the names and refuses set, delete, and reveal", async () => {
    const { ada, bob } = await setup()
    await ada("app-env.set", { name: "API_TOKEN", value: canary })
    await expect(bob("app-env.list")).resolves.toMatchObject({ canReveal: false, variables: [{ name: "API_TOKEN" }] })
    for (const [name, input] of [["app-env.set", { name: "API_TOKEN", value: "x" }], ["app-env.delete", { confirm: true, name: "API_TOKEN" }], ["app-env.reveal", {}]] as const) {
      await expect(bob(name, input, "cli"), name).rejects.toMatchObject({ code: "CONSOLE_ENV_FORBIDDEN", status: 403 })
    }
  })

  it("refuses a delete without confirm, and has no MCP tool to reveal", async () => {
    const { ada } = await setup()
    await ada("app-env.set", { name: "API_TOKEN", value: canary })
    await expect(ada("app-env.delete", { name: "API_TOKEN" })).rejects.toMatchObject({ code: "CONSOLE_OPERATION_UNCONFIRMED", status: 409 })
    await expect(ada("app-env.delete", { confirm: false, name: "API_TOKEN" })).rejects.toMatchObject({ status: 400 })
    await expect(ada("app-env.list")).resolves.toMatchObject({ variables: [{ name: "API_TOKEN" }] })
    const reveal = consoleOperations.find(operation => operation.name === "app-env.reveal")
    expect(reveal).toMatchObject({ exclude: { mcp: expect.stringContaining("context") } })
    await expect(ada("app-env.reveal")).rejects.toMatchObject({ code: "WHOCALLS_EXCLUDED", status: 404 })
  })
})

describe("access operations", () => {
  it("limits the guest roles a member can give through MCP after update_member", async () => {
    const { ada, bob, projectId } = await setup()
    const projectSections = { [projectId]: ["comments:read", "site"] }
    await ada("members.update", { id: "m2", projectIds: [projectId], projectSections })
    await expect(bob("access.site-list")).resolves.toMatchObject({ grants: [{ id: "console" }, { id: "comments-read" }] })
    await expect(bob("access.site-invite", { name: "Guest", grants: ["comments-write"] })).rejects.toMatchObject({ code: "CONSOLE_SITE_INVITE_INVALID" })
    await expect(bob("access.site-invite", { name: "Guest", grants: ["comments-read"] })).resolves.toMatchObject({ invite: { grants: ["comments-read"] } })
  })

  it.each(["cli", "mcp"] as const)("keeps the app's %s denial separate from Console access", async (surface) => {
    stubApp(surface)
    const { ada } = await setup()
    const guest = { grants: ["comments-read"], name: "Guest" }
    await expect(ada("access.site-invite", guest, surface)).rejects.toMatchObject({ code: "CONSOLE_ACCESS_DENIED", status: 403 })
    await expect(ada("access.site-list", {}, "console")).resolves.toMatchObject({ invites: [] })
    await expect(ada("access.site-invite", guest, "console")).resolves.toMatchObject({ invite: { name: "Guest" } })
  })

  it("lets an owner invite a comments guest and revoke the invite, and keeps members out", async () => {
    const { ada, bob } = await setup()
    const invited = await ada("access.comments-invite", { grants: ["comments-write"], name: "Guest" }) as { invite: { id: string }, url: string }
    expect(invited.url).toContain(`${origin}/comments/invite/`)
    await expect(ada("access.comments-list")).resolves.toMatchObject({ invites: [{ id: invited.invite.id, name: "Guest" }] })
    await expect(bob("access.comments-list")).resolves.toMatchObject({ invites: [{ id: invited.invite.id }] })
    await expect(bob("access.comments-invite", { grants: ["comments-write"], name: "Other" })).rejects.toMatchObject({ code: "CONSOLE_SITE_FORBIDDEN", status: 403 })
    await expect(bob("access.comments-revoke-invite", { confirm: true, invite: invited.invite.id })).rejects.toMatchObject({ status: 403 })
    await expect(ada("access.comments-revoke-invite", { invite: invited.invite.id })).rejects.toMatchObject({ code: "CONSOLE_OPERATION_UNCONFIRMED", status: 409 })
    await expect(ada("access.comments-revoke-invite", { confirm: true, invite: invited.invite.id })).resolves.toEqual({ revoked: true })
    await expect(ada("access.comments-revoke-access", { confirm: true, session: "missing" })).rejects.toMatchObject({ code: "CONSOLE_SITE_SESSION_NOT_FOUND", status: 404 })
  })

  it("invites a site guest, makes a phone link, and revokes with confirm, by the policy of the app", async () => {
    const { ada } = await setup()
    const invited = await ada("access.site-invite", { grants: ["comments-read"], name: "Guest" }) as { invite: { id: string }, url: string }
    expect(invited.url).toContain(`${origin}/i/`)
    await expect(ada("access.site-list")).resolves.toMatchObject({ invites: [{ id: invited.invite.id }] })
    expect(await ada("access.site-phone-link", { path: "/runs/1" }, "cli")).toMatchObject({ url: expect.stringContaining(`${origin}/go/`) })
    await expect(ada("access.site-revoke-invite", { invite: invited.invite.id })).rejects.toMatchObject({ code: "CONSOLE_OPERATION_UNCONFIRMED", status: 409 })
    await expect(ada("access.site-revoke-invite", { confirm: true, invite: invited.invite.id })).resolves.toEqual({ revoked: true })
    await expect(ada("access.site-revoke-session", { session: "missing" })).rejects.toMatchObject({ code: "CONSOLE_OPERATION_UNCONFIRMED", status: 409 })
  })
})

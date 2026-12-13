import { createHmac } from "node:crypto"
import { resolve } from "node:path"

import { createClient } from "@libsql/client"
import { betterAuth } from "better-auth"
import { drizzleAdapter } from "better-auth/adapters/drizzle"
import { and, eq } from "drizzle-orm"
import { drizzle } from "drizzle-orm/libsql"
import { migrate } from "drizzle-orm/libsql/migrator"
import { authSqliteSchema } from "vite-hub/auth/schema"
import * as authServer from "vite-hub/auth/server"
import { SecretEnv } from "vite-hub/env"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { consoleOperations } from "@vite-hub/internal/console-operations"

import consoleAuth from "../server/auth.ts"
import { ConsoleOperationProblem, runConsoleOperation } from "../server/console-operations/index.ts"
import { consoleOrganization } from "../src/invitation-apps.ts"
import { keepInvitationEmailPrivate } from "../src/invitation-privacy.ts"
import { consoleMemberApps } from "../src/member-apps.ts"
import { createConsoleProjectStore } from "../src/projects.ts"

import type { ConsoleOperationIdentity } from "../server/console-operations/index.ts"

const state = vi.hoisted(() => ({ db: undefined as unknown }))
vi.mock("vite-hub/database", () => ({ useDatabase: () => ({ db: state.db }) }))

const origin = "https://console.example.com"
const request = new Request(origin)
const { account, invitation, member, organization, user } = authSqliteSchema
const db = () => state.db as ReturnType<typeof drizzle>

const people = ["owner", "admin", "member", "outsider", "invitee", "second", "passkey"] as const
type Person = (typeof people)[number]

const as = (person: Person): ConsoleOperationIdentity => ({ team: "t1", user: { id: person } })
const run = (name: string, input: Record<string, unknown>, person: Person) => runConsoleOperation(name, { team: "t1", ...input }, { identity: as(person), request, surface: "cli" })
const refusal = async (promise: Promise<unknown>) => promise.then(() => undefined, (error: unknown) => error instanceof ConsoleOperationProblem ? error : Promise.reject(error))

function stubGitHub(users: Record<string, number | "down">) {
  vi.stubGlobal("fetch", async (input: Request | URL | string) => {
    const login = decodeURIComponent(String(input).replace("https://api.github.com/users/", ""))
    const found = users[login.toLowerCase()]
    if (found === "down") throw new TypeError("fetch failed")
    return found === undefined ? new Response("{}", { status: 404 }) : Response.json({ id: found, login })
  })
}

function stubGitHubSignIn(enabled: boolean) {
  const options = consoleAuth.options({
    env: { auth: { github: enabled ? { clientId: "client", clientSecret: new SecretEnv("secret") } : {} }, realtime: {}, vitehub: {} },
    requestOrigin: origin,
  })
  const testOptions = {
    ...options,
    baseURL: origin,
    database: drizzleAdapter(db(), { provider: "sqlite", schema: authSqliteSchema }),
    secret: "console-member-test-secret-1234567890",
  }
  vi.spyOn(authServer, "useAuth").mockReturnValue(betterAuth<ReturnType<typeof authServer.useAuth>["options"]>(testOptions))
}

beforeEach(async () => {
  process.env.VITEHUB_CONSOLE_SECRET = "s".repeat(64)
  const client = createClient({ url: ":memory:" })
  state.db = drizzle({ client })
  await migrate(db(), { migrationsFolder: resolve(import.meta.dirname, "../server/databases/default/migrations") })
  const now = new Date()
  const email = (person: Person) => person === "passkey" ? "passkey@passkey.invalid" : `${person}@example.com`
  await db().insert(user).values(people.map(id => ({ createdAt: now, email: email(id), emailVerified: true, id, name: id, updatedAt: now })))
  await db().insert(organization).values([{ createdAt: now, id: "t1", name: "Acme", slug: "acme" }, { createdAt: now, id: "t2", name: "Beta", slug: "beta" }])
  await db().insert(member).values([
    { createdAt: now, id: "m-owner", organizationId: "t1", role: "owner", userId: "owner" },
    { createdAt: now, id: "m-admin", organizationId: "t1", role: "admin", userId: "admin" },
    { createdAt: now, id: "m-member", organizationId: "t1", role: "member", userId: "member" },
    { createdAt: now, id: "m-outsider", organizationId: "t2", role: "owner", userId: "outsider" },
  ])
  await db().insert(account).values([
    { accountId: "583231", createdAt: now, id: "a1", providerId: "github", updatedAt: now, userId: "invitee" },
    { accountId: "9", createdAt: now, id: "a2", providerId: "github", updatedAt: now, userId: "passkey" },
  ])
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function browserAs(person: Person) {
  const secret = "console-invitation-test-secret-1234567890"
  const auth = betterAuth({ baseURL: origin, secret, logger: { disabled: true }, database: drizzleAdapter(db(), { provider: "sqlite", schema: authSqliteSchema }), plugins: [consoleOrganization({ database: db }), keepInvitationEmailPrivate()] })
  return async (path: string, body: Record<string, unknown>) => {
    const session = await (await auth.$context).internalAdapter.createSession(person)
    const signature = createHmac("sha256", secret).update(session.token).digest("base64")
    const cookie = `__Secure-better-auth.session_token=${encodeURIComponent(`${session.token}.${signature}`)}`
    return auth.handler(new Request(`${origin}/api/auth/organization/${path}`, { method: "POST", headers: { cookie, "content-type": "application/json", origin }, body: JSON.stringify(body) }))
  }
}

const invite = (email: string, role = "member", expiresAt = new Date(Date.now() + 3_600_000), status = "pending") =>
  db().insert(invitation).values({ createdAt: new Date(), email, expiresAt, id: `i-${email}-${role}`, inviterId: "owner", organizationId: "t1", role, status }).then(() => `i-${email}-${role}`)

describe("the member and invitation operations", () => {
  it("has a contract entry, an MCP tool, and the teams:write scope for each write", () => {
    const entries = consoleOperations.filter(({ name }) => name.startsWith("members.") || name.startsWith("invitations."))
    expect(entries.map(({ name }) => name)).toEqual(["members.list", "members.update", "members.remove", "invitations.list", "invitations.create", "invitations.resend", "invitations.cancel", "invitations.mine", "invitations.accept"])
    for (const entry of entries) expect(entry.oauthScope === "teams:write", entry.name).toBe(entry.kind !== "read")
  })

  describe("who may call each operation", () => {
    const callers: Array<[Person, "allowed" | "refused"]> = [["owner", "allowed"], ["admin", "allowed"], ["member", "refused"], ["outsider", "refused"]]

    it("members.list answers any member and refuses a person outside the team", async () => {
      const avatar = "https://example.com/avatar.png"
      await db().update(user).set({ image: avatar }).where(eq(user.id, "owner"))
      for (const person of ["owner", "admin", "member"] as const) {
        const { members } = await run("members.list", {}, person) as { members: Array<{ id: string }> }
        expect(members).toEqual(expect.arrayContaining([expect.objectContaining({ userId: "owner", image: avatar })]))
        expect(members.map(item => item.id).sort(), person).toEqual(["m-admin", "m-member", "m-owner"])
      }
      expect((await refusal(run("members.list", {}, "outsider")))?.status).toBe(403)
    })

    it.each([
      ["members.update", { id: "m-target", role: "admin" }],
      ["members.remove", { confirm: true, id: "m-target" }],
      ["invitations.list", {}],
      ["invitations.create", { email: "new@example.com" }],
    ])("%s is for owners and admins", async (name, input) => {
      for (const [person, expected] of callers) {
        await db().delete(member).where(eq(member.id, "m-target"))
        await db().insert(member).values({ createdAt: new Date(), id: "m-target", organizationId: "t1", role: "member", userId: "second" })
        const problem = await refusal(run(name, input, person))
        if (expected === "refused") expect(problem?.status, `${name} ${person}`).toBe(403)
        else expect(problem, `${name} ${person}`).toBeUndefined()
      }
    })

    it.each(["invitations.resend", "invitations.cancel"])("%s is for owners and admins", async (name) => {
      for (const [person, expected] of callers) {
        const id = await invite(`${person}@x.example`)
        const problem = await refusal(run(name, { confirm: true, id }, person))
        if (expected === "refused") expect(problem?.status, person).toBe(403)
        else expect(problem, person).toBeUndefined()
      }
    })

    const keyOf = (accountWide: boolean, person: Person, teamId: string, roles: string[], projectIds: string[] | null = null) =>
      ({ accountWide, expiresAt: Date.now() + 1000, keyId: "k1", projectIds, roles, teamId, teamName: "Acme", user: { email: `${person}@example.com`, emailVerified: true, id: person, name: person } })
    const withKey = (name: string, input: Record<string, unknown>, key: ReturnType<typeof keyOf>) => refusal(runConsoleOperation(name, input, { identity: { key }, request, surface: "cli" }))

    it("a key made in the Console reads its team but writes nothing and reaches no other team", async () => {
      const bound = keyOf(false, "owner", "t1", ["owner"])
      expect(await withKey("members.list", {}, bound)).toBeUndefined()
      expect(await withKey("invitations.list", {}, bound)).toBeUndefined()
      for (const [name, input] of [
        ["members.update", { id: "m-member", role: "admin" }],
        ["members.remove", { confirm: true, id: "m-member" }],
        ["invitations.create", { email: "new@example.com" }],
        ["invitations.resend", { id: "x" }],
        ["invitations.cancel", { confirm: true, id: "x" }],
      ] as const) {
        const problem = await withKey(name, input, bound)
        expect(problem, name).toMatchObject({ code: "CONSOLE_MEMBER_FORBIDDEN", status: 403 })
        expect(problem?.fix, name).toContain("vitehub login")
      }
      const id = await invite("outsider@example.com")
      const outsider = keyOf(false, "outsider", "t2", ["owner"])
      expect(await withKey("invitations.mine", {}, outsider)).toMatchObject({ code: "CONSOLE_MEMBER_FORBIDDEN", status: 403 })
      expect(await withKey("invitations.accept", { id }, outsider)).toMatchObject({ code: "CONSOLE_MEMBER_FORBIDDEN", status: 403 })
    })

    it("an account-wide key writes and reads invitations like its person", async () => {
      const wide = keyOf(true, "owner", "t1", ["owner"])
      expect(await withKey("invitations.create", { email: "new@example.com" }, wide)).toBeUndefined()
      expect(await withKey("invitations.mine", {}, keyOf(true, "invitee", "t2", []))).toBeUndefined()
      expect((await withKey("members.update", { id: "m-member", role: "admin" }, keyOf(true, "owner", "t1", ["owner"], ["p1"])))?.status).toBe(403)
    })

    it("a key for some projects manages no members", async () => {
      const key = keyOf(false, "owner", "t1", ["owner"], ["p1"])
      const problem = await refusal(runConsoleOperation("members.update", { id: "m-member", role: "admin" }, { identity: { key }, request, surface: "cli" }))
      expect(problem?.status).toBe(403)
      expect((await refusal(runConsoleOperation("invitations.accept", { id: "x" }, { identity: { key }, request, surface: "cli" })))?.status).toBe(403)
    })
  })

  describe("roles", () => {
    it("lets an owner make an owner, and an admin not", async () => {
      expect(await run("members.update", { id: "m-member", role: "owner" }, "owner")).toMatchObject({ member: { role: "owner" } })
      expect((await refusal(run("members.update", { id: "m-admin", role: "owner" }, "admin")))?.status).toBe(403)
      expect((await refusal(run("members.update", { id: "m-owner", role: "member" }, "admin")))?.status).toBe(403)
      expect((await refusal(run("invitations.create", { email: "a@example.com", role: "owner" }, "admin")))?.status).toBe(403)
    })

    it("keeps one owner", async () => {
      const demote = await refusal(run("members.update", { id: "m-owner", role: "admin" }, "owner"))
      expect(demote?.code).toBe("CONSOLE_TEAM_OWNER_REQUIRED")
      const remove = await refusal(run("members.remove", { confirm: true, id: "m-owner" }, "owner"))
      expect(remove?.code).toBe("CONSOLE_TEAM_OWNER_REQUIRED")
      await run("members.update", { id: "m-admin", role: "owner" }, "owner")
      expect(await run("members.update", { id: "m-owner", role: "admin" }, "owner")).toMatchObject({ member: { role: "admin" } })
    })

    it("lets an admin remove a member but not an owner, and needs confirm", async () => {
      expect((await refusal(run("members.remove", { id: "m-member" }, "admin")))?.status).toBe(409)
      expect(await run("members.remove", { confirm: true, id: "m-member" }, "admin")).toMatchObject({ removed: "m-member" })
      expect(await db().select().from(member).where(eq(member.id, "m-member"))).toEqual([])
      expect((await refusal(run("members.remove", { confirm: true, id: "m-owner" }, "admin")))?.status).toBe(403)
      expect((await refusal(run("members.remove", { confirm: true, id: "m-outsider" }, "owner")))?.status).toBe(404)
    })
  })

  describe("invitations", () => {
    it("creates by email, returns the link, and renews a pending one", async () => {
      const first = await run("invitations.create", { email: "Eve@Example.com", role: "admin" }, "admin") as { created: boolean, invitation: { id: string, invitee: string, link: string, role: string } }
      expect(first).toMatchObject({ created: true, invitation: { invitee: "eve@example.com", role: "admin" } })
      expect(first.invitation.link).toBe(`${origin}/invite/${first.invitation.id}`)
      const again = await run("invitations.create", { email: "eve@example.com" }, "admin") as { created: boolean, invitation: { id: string, role: string } }
      expect(again).toMatchObject({ created: false, invitation: { id: first.invitation.id, role: "admin" } })
      expect(await run("invitations.list", {}, "owner")).toMatchObject({ invitations: [{ id: first.invitation.id, role: "admin" }] })
    })

    it("refuses a member, a bad address, both or neither of email and github", async () => {
      expect((await refusal(run("invitations.create", { email: "member@example.com" }, "owner")))?.code).toBe("CONSOLE_INVITATION_MEMBER")
      expect((await refusal(run("invitations.create", { email: "nope" }, "owner")))?.code).toBe("CONSOLE_INVITATION_INVALID")
      expect((await refusal(run("invitations.create", { email: "a@example.com", github: "octocat" }, "owner")))?.code).toBe("CONSOLE_INVITATION_INVALID")
      expect((await refusal(run("invitations.create", {}, "owner")))?.code).toBe("CONSOLE_INVITATION_INVALID")
    })

    it("resolves a GitHub login to the Console account that signed in with it", async () => {
      stubGitHub({ invitee: 583231 })
      const result = await run("invitations.create", { github: "@Invitee" }, "owner")
      expect(result).toMatchObject({ created: true, invitation: { invitee: "@invitee" } })
      expect(JSON.stringify(result)).not.toContain("invitee@example.com")
      const [stored] = await db().select().from(invitation)
      expect(stored?.email).toBe("invitee@example.com")
      const listed = await run("invitations.list", {}, "admin")
      expect(listed).toMatchObject({ invitations: [{ invitee: "@invitee" }] })
      expect(JSON.stringify(listed)).not.toContain("invitee@example.com")
    })

    it("lists an expired GitHub invitation on request so a manager can resend it", async () => {
      stubGitHub({ invitee: 583231 })
      const { invitation: created } = await run("invitations.create", { github: "invitee", projectIds: [] }, "owner") as { invitation: { id: string } }
      const expiresAt = new Date("2020-01-01T00:00:00Z")
      await db().update(invitation).set({ expiresAt }).where(eq(invitation.id, created.id))
      expect(await run("invitations.list", {}, "admin")).toMatchObject({ invitations: [] })
      const listed = await run("invitations.list", { includeExpired: true }, "admin")
      expect(listed).toMatchObject({ invitations: [{ id: created.id, invitee: "@invitee", expiresAt: expiresAt.toISOString(), projectIds: [] }] })
      expect(JSON.stringify(listed)).not.toContain("invitee@example.com")
      expect((await refusal(run("invitations.accept", { id: created.id }, "invitee")))?.code).toBe("CONSOLE_INVITATION_NOT_FOUND")
      await run("invitations.resend", { id: created.id }, "admin")
      expect(await run("invitations.list", {}, "admin")).toMatchObject({ invitations: [{ id: created.id, invitee: "@invitee", projectIds: [] }] })
      expect(await run("invitations.accept", { id: created.id }, "invitee")).toMatchObject({ member: { userId: "invitee", projectIds: [] } })
    })

    it("keeps email and GitHub links separate when they address the same recipient", async () => {
      stubGitHub({ invitee: 583231 })
      const emailId = await invite("invitee@example.com")
      const created = await run("invitations.create", { github: "invitee", role: "admin" }, "admin") as { invitation: { id: string } }
      expect(created).toMatchObject({ created: true, invitation: { invitee: "@invitee" } })
      expect(created.invitation.id).not.toBe(emailId)
      expect(JSON.stringify(created)).not.toContain("invitee@example.com")
      const renewed = await run("invitations.create", { github: "invitee" }, "admin")
      expect(renewed).toMatchObject({ created: false, invitation: { id: created.invitation.id, invitee: "@invitee", role: "admin" } })
      expect(JSON.stringify(renewed)).not.toContain("invitee@example.com")
      expect(await run("invitations.create", { email: "invitee@example.com" }, "admin")).toMatchObject({ created: false, invitation: { id: emailId, invitee: "invitee@example.com" } })
    })

    it("does not name the email of a GitHub login when the person is already a member", async () => {
      stubGitHub({ invitee: 583231 })
      await db().insert(member).values({ createdAt: new Date(), id: "m-invitee", organizationId: "t1", role: "member", userId: "invitee" })
      const known = await refusal(run("invitations.create", { github: "invitee" }, "admin"))
      expect(known?.code).toBe("CONSOLE_INVITATION_MEMBER")
      expect(known?.message).not.toContain("invitee@example.com")
    })

    it("lets the invited person accept an invitation made from a GitHub login", async () => {
      stubGitHub({ invitee: 583231 })
      const { invitation: created } = await run("invitations.create", { github: "invitee" }, "owner") as { invitation: { id: string } }
      expect(await run("invitations.accept", { id: created.id }, "invitee")).toMatchObject({ member: { userId: "invitee" } })
    })

    it("keeps the GitHub email private in browser organization responses", async () => {
      stubGitHub({ invitee: 583231 })
      await run("invitations.create", { github: "invitee" }, "owner")
      const emailId = await invite("other@example.com")
      const [stored] = await db().select().from(invitation).where(eq(invitation.email, "invitee@example.com"))
      if (!stored) throw new Error("Missing GitHub invitation")
      const secret = "console-invitation-test-secret-1234567890"
      const auth = betterAuth({ baseURL: origin, secret, logger: { disabled: true }, database: drizzleAdapter(db(), { provider: "sqlite", schema: authSqliteSchema }), plugins: [consoleOrganization({ database: db }), keepInvitationEmailPrivate()] })
      const session = await (await auth.$context).internalAdapter.createSession("owner")
      const signature = createHmac("sha256", secret).update(session.token).digest("base64")
      const headers = { cookie: `__Secure-better-auth.session_token=${encodeURIComponent(`${session.token}.${signature}`)}` }
      const request = async (path: string, body?: Record<string, unknown>, status = 200) => {
        const response = await auth.handler(new Request(`${origin}/api/auth/organization/${path}`, body
          ? { method: "POST", headers: { ...headers, "content-type": "application/json", origin }, body: JSON.stringify(body) }
          : { headers }))
        expect(response.status, path).toBe(status)
        const result: unknown = await response.json()
        expect(JSON.stringify(result)).not.toContain(stored.email)
        return result
      }
      const visible = expect.arrayContaining([expect.objectContaining({ id: stored.id, email: "@invitee" }), expect.objectContaining({ id: emailId, email: "other@example.com" })])
      expect(await request("list-invitations?organizationId=t1")).toEqual(visible)
      expect(await request("get-full-organization?organizationId=t1")).toMatchObject({ invitations: visible })
      expect(await request("invite-member", { email: "583232@GitHub.Invalid", organizationId: "t1", role: "member" }, 400)).toMatchObject({ code: "CONSOLE_INVITATION_INVALID" })
      expect(await request("invite-member", { email: "new@example.com", organizationId: "t1", role: "member" })).toMatchObject({ email: "new@example.com" })
      const refused = await request("invite-member", { email: stored.email, organizationId: "t1", resend: true, role: "member" }, 400)
      expect(JSON.stringify(refused)).not.toContain(stored.id)
      expect(await request("cancel-invitation", { invitationId: stored.id })).toMatchObject({ id: stored.id, email: "@invitee" })
    })

    it("only invites a linked GitHub login when GitHub sign-in is unavailable", async () => {
      stubGitHubSignIn(false)
      stubGitHub({ octocat: 583_232, invitee: 583_231 })
      expect(await refusal(run("invitations.create", { github: "octocat" }, "owner"))).toMatchObject({
        code: "CONSOLE_GITHUB_SIGN_IN_UNAVAILABLE",
        fix: expect.stringContaining("GITHUB_CLIENT_SECRET"),
        status: 409,
      })
      expect(await db().select().from(invitation)).toEqual([])
      expect(await run("invitations.create", { github: "invitee" }, "owner")).toMatchObject({ created: true, invitation: { invitee: "@invitee" } })
    })

    it("invites a GitHub login that has not signed in, and shows only the login", async () => {
      stubGitHubSignIn(true)
      stubGitHub({ octocat: 583_232 })
      const result = await run("invitations.create", { github: "@Octocat", projectIds: [] }, "owner")
      expect(result).toMatchObject({ created: true, invitation: { invitee: "@octocat", projectIds: [] } })
      expect(JSON.stringify(result)).not.toContain("github.invalid")
      expect((result as { next: string }).next).toContain("GitHub account @octocat")
      const [stored] = await db().select().from(invitation)
      expect(stored?.email).toBe("583232@github.invalid")
      expect(stored?.id).toMatch(/^gh\.octocat\./u)
      const listed = await run("invitations.list", {}, "admin")
      expect(listed).toMatchObject({ invitations: [{ invitee: "@octocat", projectIds: [] }] })
      expect(JSON.stringify(listed)).not.toContain("github.invalid")
      const again = await run("invitations.create", { github: "octocat", role: "admin" }, "admin")
      expect(again).toMatchObject({ created: false, invitation: { id: stored?.id, role: "member" } })
      expect(again).toMatchObject({
        invitation: { projectIds: [] },
        next: expect.stringContaining("GitHub account @octocat"),
      })
      expect(await db().select().from(invitation)).toHaveLength(1)
    })

    it("refuses a GitHub login that GitHub does not know, a missing email, and a bad login", async () => {
      stubGitHub({ ghost: 9 })
      expect((await refusal(run("invitations.create", { github: "nobody-here" }, "owner")))).toMatchObject({ code: "CONSOLE_GITHUB_USER_UNKNOWN", status: 404 })
      expect((await refusal(run("invitations.create", { github: "ghost" }, "owner")))?.code).toBe("CONSOLE_GITHUB_EMAIL_MISSING")
      expect((await refusal(run("invitations.create", { github: "not a login" }, "owner")))?.code).toBe("CONSOLE_INVITATION_INVALID")
      stubGitHub({ down: "down" })
      expect((await refusal(run("invitations.create", { github: "down" }, "owner")))?.status).toBe(502)
      expect(await db().select().from(invitation)).toEqual([])
    })

    it("refuses an email invitation to the github.invalid address of a waiting GitHub invitation", async () => {
      expect((await refusal(run("invitations.create", { email: "583232@github.invalid" }, "owner")))?.code).toBe("CONSOLE_INVITATION_INVALID")
      expect((await refusal(run("invitations.create", { email: "583232@GitHub.Invalid" }, "owner")))?.code).toBe("CONSOLE_INVITATION_INVALID")
      expect(await db().select().from(invitation)).toEqual([])
    })

    it("does not list or let a Console account accept a waiting GitHub invitation", async () => {
      stubGitHubSignIn(true)
      stubGitHub({ octocat: 583_232 })
      const { invitation: created } = await run("invitations.create", { github: "octocat" }, "owner") as { invitation: { id: string } }
      expect((await run("invitations.mine", {}, "invitee") as { invitations: unknown[] }).invitations).toEqual([])
      expect((await refusal(run("invitations.accept", { id: created.id }, "invitee")))?.code).toBe("CONSOLE_INVITATION_RECIPIENT")
    })

    it("resends with a new expiry and cancels", async () => {
      const id = await invite("eve@example.com", "member", new Date(Date.now() + 1000))
      const resent = await run("invitations.resend", { id }, "admin") as { invitation: { expiresAt: string } }
      expect(new Date(resent.invitation.expiresAt).getTime()).toBeGreaterThan(Date.now() + 40 * 3_600_000)
      expect(await run("invitations.cancel", { confirm: true, id }, "admin")).toMatchObject({ canceled: id })
      expect((await refusal(run("invitations.resend", { id }, "admin")))?.status).toBe(404)
      expect((await refusal(run("invitations.cancel", { id }, "admin")))?.status).toBe(409)
      expect(await run("invitations.list", {}, "owner")).toMatchObject({ invitations: [] })
    })

    it("only an owner resends an invitation for an owner", async () => {
      const id = await invite("boss@example.com", "owner")
      expect((await refusal(run("invitations.resend", { id }, "admin")))?.status).toBe(403)
      expect(await refusal(run("invitations.resend", { id }, "owner"))).toBeUndefined()
    })

    it("lists and accepts an invitation for the signed-in email only", async () => {
      const id = await invite("invitee@example.com", "admin")
      await invite("other@example.com")
      await invite("invitee@example.com", "member", new Date(Date.now() - 1000))
      const mine = await run("invitations.mine", {}, "invitee") as { invitations: Array<{ id: string, teamName: string }> }
      expect(mine.invitations.map(item => [item.id, item.teamName])).toEqual([[id, "Acme"]])
      expect((await run("invitations.mine", {}, "passkey") as { invitations: unknown[] }).invitations).toEqual([])

      expect((await refusal(run("invitations.accept", { id }, "second")))?.code).toBe("CONSOLE_INVITATION_RECIPIENT")
      expect(await run("invitations.accept", { id }, "invitee")).toMatchObject({ member: { role: "admin", userId: "invitee" }, team: { id: "t1", name: "Acme" } })
      const [joined] = await db().select().from(member).where(and(eq(member.organizationId, "t1"), eq(member.userId, "invitee")))
      expect(joined?.role).toBe("admin")
      expect((await refusal(run("invitations.accept", { id }, "invitee")))?.status).toBe(404)
    })

    it("refuses an expired invitation", async () => {
      const id = await invite("invitee@example.com", "member", new Date(Date.now() - 1000))
      expect((await refusal(run("invitations.accept", { id }, "invitee")))?.status).toBe(404)
    })

    it("does not reveal invitations to an account with an unverified email", async () => {
      await invite("invitee@example.com")
      await db().update(user).set({ emailVerified: false }).where(eq(user.id, "invitee"))
      expect(await run("invitations.mine", {}, "invitee")).toEqual({ invitations: [] })
    })
  })

  describe("app lists in invitations", () => {
    async function apps() {
      const store = createConsoleProjectStore(db(), "s".repeat(64), "t1")
      const docs = (await store.create({ createdBy: "owner", label: "Docs", url: "https://docs.example.com" }))!
      const shop = (await store.create({ createdBy: "owner", label: "Shop", url: "https://shop.example.com" }))!
      return { docs: docs.id, shop: shop.id }
    }
    const appRows = (userId: string) => db().select({ projectIds: consoleMemberApps.projectIds }).from(consoleMemberApps)
      .innerJoin(member, eq(consoleMemberApps.memberId, member.id)).where(and(eq(member.organizationId, "t1"), eq(member.userId, userId)))
    const create = async (input: Record<string, unknown>, person: Person = "admin") => (await run("invitations.create", { email: "invitee@example.com", ...input }, person) as { created: boolean, invitation: { id: string, projectIds: string[] | null, projectSections?: Record<string, string[]> } })

    it("limits the person to the apps of the invitation when they accept through the operation", async () => {
      const { docs } = await apps()
      const { invitation: created } = await create({ projectIds: [docs] })
      expect(created.projectIds).toEqual([docs])
      expect(await run("invitations.list", {}, "owner")).toMatchObject({ invitations: [{ id: created.id, projectIds: [docs] }] })
      expect(await run("invitations.mine", {}, "invitee")).toMatchObject({ invitations: [{ id: created.id, projectIds: [docs] }] })
      expect(await run("invitations.accept", { id: created.id }, "invitee")).toMatchObject({ invitation: { projectIds: [docs] }, member: { projectIds: [docs], role: "member", userId: "invitee" } })
      expect(await appRows("invitee")).toEqual([{ projectIds: [docs] }])
      const { members } = await run("members.list", {}, "owner") as { members: Array<{ userId: string, projectIds: string[] | null }> }
      expect(members.find(item => item.userId === "invitee")?.projectIds).toEqual([docs])
    })

    it("gives the same result when the person accepts through the Better Auth endpoint of the page", async () => {
      const { docs } = await apps()
      const { invitation: created } = await create({ projectIds: [docs] })
      const accepted = await browserAs("invitee")("accept-invitation", { invitationId: created.id })
      expect(accepted.status).toBe(200)
      expect(await db().select({ role: member.role }).from(member).where(and(eq(member.organizationId, "t1"), eq(member.userId, "invitee")))).toEqual([{ role: "member" }])
      expect(await appRows("invitee")).toEqual([{ projectIds: [docs] }])
    })

    it("creates no policy row for an invitation without a list, on either path", async () => {
      for (const [person, accept] of [
        ["invitee", (id: string) => run("invitations.accept", { id }, "invitee")],
        ["second", async (id: string) => expect((await browserAs("second")("accept-invitation", { invitationId: id })).status).toBe(200)],
      ] as const) {
        const { invitation: created } = await create({ email: `${person}@example.com` })
        expect(created.projectIds).toBeNull()
        await accept(created.id)
        expect(await appRows(person), person).toEqual([])
      }
    })

    it("refuses the wrong recipient and an existing member without changing app access", async () => {
      const { docs } = await apps()
      await db().insert(consoleMemberApps).values({ projectIds: [docs], memberId: "m-member" })
      const { invitation: created } = await create({ email: "second@example.com" })
      const accept = browserAs("member")
      expect((await accept("accept-invitation", { invitationId: created.id })).status).toBe(403)
      const own = await invite("member@example.com")
      expect((await accept("accept-invitation", { invitationId: own })).status).toBe(409)
      expect(await refusal(run("invitations.accept", { id: own }, "member"))).toMatchObject({ status: 409, code: "CONSOLE_INVITATION_MEMBER" })
      expect(await db().select({ id: member.id }).from(member).where(and(eq(member.userId, "member"), eq(member.organizationId, "t1")))).toEqual([{ id: "m-member" }])
      expect(await db().select({ status: invitation.status }).from(invitation).where(eq(invitation.id, own))).toEqual([{ status: "pending" }])
      expect(await appRows("member")).toEqual([{ projectIds: [docs] }])
    })

    it("accepts only one of two invitations when the browser and account operation race", async () => {
      const { docs } = await apps()
      stubGitHub({ octocat: 583231 })
      const { invitation: restricted } = await create({ projectIds: [docs] })
      const { invitation: unrestricted } = await run("invitations.create", { github: "octocat" }, "admin") as { invitation: { id: string } }
      const [browser, operation] = await Promise.all([
        browserAs("invitee")("accept-invitation", { invitationId: restricted.id }),
        refusal(run("invitations.accept", { id: unrestricted.id }, "invitee")),
      ])
      expect([browser.status, operation?.status ?? 200].sort()).toEqual([200, 409])
      expect(await db().select({ id: member.id }).from(member).where(and(eq(member.userId, "invitee"), eq(member.organizationId, "t1")))).toHaveLength(1)
      expect(await appRows("invitee")).toEqual(browser.ok ? [{ projectIds: [docs] }] : [])
    })

    it("refuses a list for a role other than member, and an app of another team", async () => {
      const { docs } = await apps()
      expect(await refusal(run("invitations.create", { email: "new@example.com", projectIds: [docs], role: "admin" }, "owner"))).toMatchObject({ code: "CONSOLE_MEMBER_APPS_ROLE_INVALID", status: 400 })
      const other = (await createConsoleProjectStore(db(), "s".repeat(64), "t2").create({ createdBy: "outsider", url: "https://elsewhere.example.com" }))!
      expect(await refusal(run("invitations.create", { email: "new@example.com", projectIds: [other.id] }, "owner"))).toMatchObject({ code: "CONSOLE_API_KEY_PROJECT_UNKNOWN", status: 400 })
      expect(await db().select().from(invitation)).toEqual([])
    })

    it("replaces the list when an invitation is renewed with one, and keeps it when the renewal omits it", async () => {
      const { docs, shop } = await apps()
      const { invitation: first } = await create({ projectIds: [docs] })
      expect(await create({ projectIds: [shop] })).toMatchObject({ created: false, invitation: { id: first.id, projectIds: [shop] } })
      expect(await create({})).toMatchObject({ created: false, invitation: { id: first.id, projectIds: [shop] } })
      expect(await create({ projectIds: null })).toMatchObject({ created: false, invitation: { id: first.id, projectIds: null } })
      expect(await run("invitations.accept", { id: first.id }, "invitee")).toMatchObject({ member: { projectIds: null } })
      expect(await appRows("invitee")).toEqual([])
    })

    const sectionRows = (userId: string) => db().select({ projectIds: consoleMemberApps.projectIds, projectSections: consoleMemberApps.projectSections }).from(consoleMemberApps)
      .innerJoin(member, eq(consoleMemberApps.memberId, member.id)).where(and(eq(member.organizationId, "t1"), eq(member.userId, userId)))

    it("carries section limits to the new member on both acceptance paths", async () => {
      const { docs, shop } = await apps()
      for (const [person, accept] of [
        ["invitee", async (id: string) => expect(await run("invitations.accept", { id }, "invitee")).toMatchObject({ invitation: { projectSections: { [docs]: ["comments:read"] } }, member: { projectSections: { [docs]: ["comments:read"] } } })],
        ["second", async (id: string) => expect((await browserAs("second")("accept-invitation", { invitationId: id })).status).toBe(200)],
      ] as const) {
        const { invitation: created } = await create({ email: `${person}@example.com`, projectIds: [docs, shop], projectSections: { [docs]: ["comments:read"] } })
        expect(created).toMatchObject({ projectIds: [docs, shop], projectSections: { [docs]: ["comments:read"] } })
        expect(await run("invitations.list", {}, "owner")).toMatchObject({ invitations: [{ id: created.id, projectSections: { [docs]: ["comments:read"] } }] })
        expect(await run("invitations.mine", {}, person)).toMatchObject({ invitations: [{ id: created.id, projectSections: { [docs]: ["comments:read"] } }] })
        await accept(created.id)
        expect(await sectionRows(person), person).toEqual([{ projectIds: [docs, shop], projectSections: { [docs]: ["comments:read"] } }])
      }
    })

    it("keeps, prunes, replaces, and clears section limits on renewal", async () => {
      const { docs, shop } = await apps()
      const { invitation: first } = await create({ projectIds: [docs, shop], projectSections: { [docs]: ["site"], [shop]: ["comments:read"] } })
      expect((await create({})).invitation).toMatchObject({ id: first.id, projectSections: { [docs]: ["site"], [shop]: ["comments:read"] } })
      expect((await create({ projectIds: [docs] })).invitation).toMatchObject({ projectIds: [docs], projectSections: { [docs]: ["site"] } })
      expect((await create({ projectSections: { [docs]: ["comments"] } })).invitation).toMatchObject({ projectIds: [docs], projectSections: { [docs]: ["comments"] } })
      expect((await create({ projectSections: {} })).invitation).not.toHaveProperty("projectSections")
      expect(await refusal(create({ projectSections: { [shop]: ["site"] } }))).toMatchObject({ code: "CONSOLE_MEMBER_SECTIONS_APP_INVALID", status: 400 })
      expect(await run("invitations.accept", { id: first.id }, "invitee")).toMatchObject({ member: { projectIds: [docs] } })
      expect(await sectionRows("invitee")).toEqual([{ projectIds: [docs], projectSections: null }])
    })

    it("refuses section limits without an app list, and for owners and admins", async () => {
      const { docs } = await apps()
      expect(await refusal(run("invitations.create", { email: "new@example.com", projectIds: [docs], projectSections: { [docs]: ["mcp-client:read"] } }, "owner"))).toMatchObject({ code: "CONSOLE_MEMBER_SECTIONS_INVALID", status: 400 })
      expect(await refusal(run("invitations.create", { email: "new@example.com", projectSections: { [docs]: ["site"] } }, "owner"))).toMatchObject({ code: "CONSOLE_MEMBER_SECTIONS_APP_INVALID", status: 400 })
      expect(await refusal(run("invitations.create", { email: "new@example.com", projectSections: { [docs]: ["site"] }, role: "admin" }, "owner"))).toMatchObject({ code: "CONSOLE_MEMBER_SECTIONS_ROLE_INVALID", status: 400 })
      expect(await db().select().from(invitation)).toEqual([])
    })
  })
})

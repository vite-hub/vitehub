import { createHmac } from "node:crypto"
import { fileURLToPath } from "node:url"

import { passkey } from "@better-auth/passkey"
import { defineAuth } from "@vite-hub/auth"
import { createAuthForRequest, resetAuth } from "@vite-hub/auth/internal/server"
import { authSqliteSchema } from "@vite-hub/auth/schema"
import { runWithActiveCloudflareEnv } from "@vite-hub/internal/runtime/cloudflare-env"
import { createClient } from "@libsql/client"
import { drizzleAdapter } from "better-auth/adapters/drizzle"
import { drizzle } from "drizzle-orm/libsql"
import { migrate } from "drizzle-orm/libsql/migrator"
import { afterEach, describe, expect, it, vi } from "vitest"

import type { GenericEndpointContext } from "better-auth"
import { adoptGitHubEmail, bindGitHubInvitations, githubInvitationEmail, passkeySignUp, readConsoleAccount, sessionTeam } from "../src/accounts.ts"
import { acceptConsoleInvitation, consoleOrganization, writeInvitationApps } from "../src/invitation-apps.ts"
import { createConsoleProjectStore } from "../src/projects.ts"

import signInMethods from "../server/api/sign-in-methods.get.ts"

const { useAuth } = vi.hoisted(() => ({ useAuth: vi.fn() }))
vi.mock("vite-hub/auth/server", () => ({ useAuth }))

const origin = "https://console.example.com"
const clients: ReturnType<typeof createClient>[] = []

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  useAuth.mockReset()
  resetAuth()
  clients.splice(0).forEach(client => client.close())
})

function stubGitHub(account: { id: number, email: string, membership: number | "network", token?: string, verified?: boolean }) {
  vi.stubGlobal("fetch", async (input: Request | URL | string) => {
    const url = input instanceof Request ? input.url : String(input)
    if (url.startsWith("https://github.com/login/oauth/access_token")) return Response.json({ access_token: account.token ?? `gho_console_${account.id}`, token_type: "bearer", scope: "read:user,user:email,read:org" })
    if (url === "https://api.github.com/user") return Response.json({ id: account.id, login: "person", name: "Person", email: account.email, avatar_url: "" })
    if (url === "https://api.github.com/user/emails") return Response.json([{ email: account.email, primary: true, verified: account.verified ?? true, visibility: "public" }])
    if (url.startsWith("https://api.github.com/user/memberships/orgs/acme")) {
      if (account.membership === "network") throw new TypeError("fetch failed")
      return account.membership === 200 ? Response.json({ state: "active" }) : new Response(null, { status: account.membership })
    }
    throw new Error(`Unexpected request to ${url}`)
  })
}

async function createConsoleAuth() {
  const client = createClient({ url: ":memory:" })
  clients.push(client)
  await client.execute("PRAGMA foreign_keys = ON")
  const db = drizzle({ client })
  await migrate(db, { migrationsFolder: fileURLToPath(new URL("../server/databases/default/migrations/", import.meta.url)) })
  await db.insert(authSqliteSchema.verification).values({ id: "open-sign-ups", identifier: "vitehub-sign-up-mode", value: "open", expiresAt: new Date("9999-12-31T00:00:00Z") })
  const options = {
    secret: "console-members-gate-tests-secret-1234567890",
    logger: { disabled: true },
    database: drizzleAdapter(db, { provider: "sqlite", schema: authSqliteSchema }),
    socialProviders: { github: { clientId: "client", clientSecret: "secret" } },
    account: { accountLinking: { allowDifferentEmails: true } },
    databaseHooks: {
      account: {
        create: { async after(account: Parameters<typeof adoptGitHubEmail>[0], context: GenericEndpointContext | null) {
          await adoptGitHubEmail(account, context)
          await bindGitHubInvitations(account, context)
        } },
        update: { async after(account: Parameters<typeof adoptGitHubEmail>[0], context: GenericEndpointContext | null) {
          await adoptGitHubEmail(account, context)
          await bindGitHubInvitations(account, context)
        } },
      },
      session: { create: { async before(session: { userId: string }) {
        return { data: { ...session, activeOrganizationId: await sessionTeam(session.userId, db) ?? null } }
      } } },
    },
    plugins: [consoleOrganization({ database: () => db }), passkey({ rpName: "ViteHub Console", registration: passkeySignUp })],
  }
  const definition = defineAuth(() => options)
  const auth = () => createAuthForRequest(definition, new Request(origin))
  const users = async () => (await (await auth().$context).adapter.findMany<{ email: string }>({ model: "user" })).map(user => user.email)
  const signInAccount = async () => {
    const { cookie } = await githubSignIn(auth(), "/?welcome")
    const response = await auth().handler(new Request(`${origin}/api/auth/get-session`, { headers: { cookie } }))
    const { session, user } = await response.json() as { session: { activeOrganizationId: string }, user: { id: string, email: string, emailVerified: boolean } }
    return readConsoleAccount(db, user, session.activeOrganizationId)
  }
  return { auth, db, signInAccount, users }
}

type ConsoleAuth = ReturnType<Awaited<ReturnType<typeof createConsoleAuth>>["auth"]>

function cookieHeader(...responses: Response[]) {
  const cookies = new Map<string, string>()
  for (const value of responses.flatMap(response => response.headers.getSetCookie())) {
    const pair = value.split(";")[0]!
    const name = pair.slice(0, pair.indexOf("="))
    if (/;\s*max-age=0(?:;|$)/i.test(value)) cookies.delete(name)
    else cookies.set(name, pair)
  }
  return [...cookies.values()].join("; ")
}

async function githubSignIn(auth: ConsoleAuth, callbackURL = "/") {
  const start = await auth.handler(new Request(`${origin}/api/auth/sign-in/social`, {
    body: JSON.stringify({ provider: "github", callbackURL, errorCallbackURL: "/sign-in" }),
    headers: { "content-type": "application/json", origin },
    method: "POST",
  }))
  expect(start.status).toBe(200)
  const { url } = await start.json() as { url: string }
  const state = new URL(url).searchParams.get("state")
  const callback = await auth.handler(new Request(`${origin}/api/auth/callback/github?code=code&state=${state}`, { headers: { cookie: cookieHeader(start) } }))
  expect(callback.status).toBe(302)
  return {
    cookie: cookieHeader(callback),
    error: new URL(callback.headers.get("location")!, origin).searchParams.get("error"),
    scopes: new URL(url).searchParams.get("scope")?.split(" ") ?? [],
  }
}

function passkeyOptions(auth: ConsoleAuth, cookie?: string) {
  return auth.handler(new Request(`${origin}/api/auth/passkey/generate-register-options?context=Ada`, { headers: { origin, ...(cookie ? { cookie } : {}) } }))
}

describe("Console sign-in with VITEHUB_MEMBERS=github-org:<org>", () => {
  it("lets in an active member of the organization, asks for read:org, and lets the member add a passkey", async () => {
    vi.stubEnv("VITEHUB_MEMBERS", "github-org:acme")
    stubGitHub({ id: 101, email: "ada@example.com", membership: 200 })
    const { auth, users } = await createConsoleAuth()

    const signIn = await githubSignIn(auth())

    expect(signIn.error).toBeNull()
    expect(signIn.scopes).toContain("read:org")
    expect(await users()).toEqual(["ada@example.com"])
    expect((await passkeyOptions(auth(), signIn.cookie)).status).toBe(200)
  })

  it("refuses a person who is not a member, and keeps no account", async () => {
    vi.stubEnv("VITEHUB_MEMBERS", "github-org:acme")
    stubGitHub({ id: 102, email: "eve@example.com", membership: 404 })
    const { auth, users } = await createConsoleAuth()

    expect((await githubSignIn(auth())).error).toBe("AUTH_NOT_MEMBER")
    expect(await users()).toEqual([])
  })

  it.each([503, "network"] as const)("refuses the sign-in when GitHub cannot answer the membership check (%s)", async (membership) => {
    vi.stubEnv("VITEHUB_MEMBERS", "github-org:acme")
    stubGitHub({ id: membership === 503 ? 103 : 104, email: "ada@example.com", membership })
    const { auth, users } = await createConsoleAuth()

    expect((await githubSignIn(auth())).error).toBe("AUTH_GITHUB_UNAVAILABLE")
    expect(await users()).toEqual([])
  })

  it("checks the membership again on the next sign-in", async () => {
    vi.stubEnv("VITEHUB_MEMBERS", "github-org:acme")
    stubGitHub({ id: 105, email: "ada@example.com", membership: 200 })
    const { auth } = await createConsoleAuth()
    expect((await githubSignIn(auth())).error).toBeNull()

    stubGitHub({ id: 105, email: "ada@example.com", membership: 404, token: "gho_console_105_after_leaving_acme" })

    expect((await githubSignIn(auth())).error).toBe("AUTH_NOT_MEMBER")
  })

  it("refuses passkey sign-up of a new account before the browser makes a passkey", async () => {
    vi.stubEnv("VITEHUB_MEMBERS", "github-org:acme")
    const { auth, users } = await createConsoleAuth()

    const response = await passkeyOptions(auth())

    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ code: "AUTH_NOT_MEMBER" })
    expect(await users()).toEqual([])
  })

  it("closes passkey sign-up and discovery with a Worker binding alone", async () => {
    vi.stubEnv("VITEHUB_MEMBERS", undefined)
    const { auth } = await createConsoleAuth()
    useAuth.mockImplementation(auth)

    await runWithActiveCloudflareEnv({ VITEHUB_MEMBERS: "github-org:acme" }, async () => {
      expect((await passkeyOptions(auth())).status).toBe(403)
      const discovery = await signInMethods.fetch(new Request(`${origin}/api/sign-in-methods`))
      expect(await discovery.json()).toEqual({ github: true, passkeySignUp: false })
    })
  })

  it("refuses to create a passkey account after verification while the list is set", async () => {
    vi.stubEnv("VITEHUB_MEMBERS", "github-org:acme")
    const { auth } = await createConsoleAuth()
    const createUser = vi.fn()
    const context = await auth().$context
    const ctx = { context: { ...context, internalAdapter: { ...context.internalAdapter, createUser } } } satisfies Pick<GenericEndpointContext, "context">
    await expect(passkeySignUp.afterVerification({ ctx, user: { id: "new", name: "Eve" } })).rejects.toMatchObject({ body: { code: "AUTH_NOT_MEMBER" } })
    expect(createUser).not.toHaveBeenCalled()
  })
})

describe("Console sign-in without VITEHUB_MEMBERS", () => {
  it("lets anyone sign up with GitHub or a passkey, and asks GitHub for no organization scope", async () => {
    vi.stubEnv("VITEHUB_MEMBERS", "")
    stubGitHub({ id: 107, email: "eve@example.com", membership: 404 })
    const { auth, users } = await createConsoleAuth()

    const signIn = await githubSignIn(auth())

    expect(signIn.error).toBeNull()
    expect(signIn.scopes).not.toContain("read:org")
    expect(await users()).toEqual(["eve@example.com"])
    expect((await passkeyOptions(auth())).status).toBe(200)
    useAuth.mockImplementation(auth)
    expect(await (await signInMethods.fetch(new Request(`${origin}/api/sign-in-methods`))).json()).toEqual({ github: true, passkeySignUp: true })
  })
})

describe("Console invitations at sign-in", () => {
  async function waitingInvitation(auth: ConsoleAuth, recipient: number | string, options: { expiresAt?: Date, role?: string, status?: string } = {}) {
    const { adapter, internalAdapter } = await auth.$context
    const now = new Date()
    const inviter = await internalAdapter.createUser({ email: "owner@example.com", emailVerified: true, name: "Owner" }, { method: "passkey" })
    await adapter.create({ model: "organization", data: { createdAt: now, name: "Acme", slug: "acme" } })
    const [team] = await adapter.findMany<{ id: string }>({ model: "organization" })
    const email = typeof recipient === "number" ? githubInvitationEmail(recipient) : recipient
    const row = { createdAt: now, email, expiresAt: options.expiresAt ?? new Date(Date.now() + 3_600_000), id: "gh.octocat.waiting", inviterId: inviter.id, organizationId: team!.id, role: options.role ?? "member", status: options.status ?? "pending" }
    await adapter.create({ model: "invitation", data: row, forceAllowId: true })
    const stored = () => adapter.findOne<{ email: string, status: string }>({ model: "invitation", where: [{ field: "id", value: row.id }] })
    return { id: row.id, teamId: row.organizationId, stored }
  }

  const accept = (auth: ConsoleAuth, cookie: string, invitationId: string) => auth.handler(new Request(`${origin}/api/auth/organization/accept-invitation`, {
    body: JSON.stringify({ invitationId }),
    headers: { "content-type": "application/json", cookie, origin },
    method: "POST",
  }))

  it("takes the email of the account that signs in with that GitHub id, and Better Auth accepts it", async () => {
    stubGitHub({ id: 201, email: "Octo@Example.com", membership: 200 })
    const { auth } = await createConsoleAuth()
    const { id, stored } = await waitingInvitation(auth(), 201)

    const signIn = await githubSignIn(auth())

    expect(signIn.error).toBeNull()
    expect((await stored())?.email).toBe("octo@example.com")
    expect((await accept(auth(), signIn.cookie, id)).status).toBe(200)
  })

  it("joins only the invited team and opens it on subsequent sign-ins", async () => {
    stubGitHub({ id: 204, email: "octo@example.com", membership: 200 })
    const { auth } = await createConsoleAuth()
    const { id, teamId } = await waitingInvitation(auth(), 204)
    const first = await githubSignIn(auth())
    const { adapter } = await auth().$context
    expect(await adapter.findMany({ model: "member" })).toHaveLength(0)
    expect((await accept(auth(), first.cookie, id)).status).toBe(200)

    const { cookie } = await githubSignIn(auth())
    const response = await auth().handler(new Request(`${origin}/api/auth/get-session`, { headers: { cookie } }))
    expect(await response.json()).toMatchObject({ session: { activeOrganizationId: teamId } })
    expect(await adapter.findMany({ model: "organization" })).toEqual([expect.objectContaining({ id: teamId })])
  })

  it("does not give it to a GitHub account with another id, even with the same login", async () => {
    stubGitHub({ id: 202, email: "impostor@example.com", membership: 200 })
    const { auth } = await createConsoleAuth()
    const { id, stored } = await waitingInvitation(auth(), 201)

    const signIn = await githubSignIn(auth())

    expect((await stored())?.email).toBe("201@github.invalid")
    expect((await accept(auth(), signIn.cookie, id)).status).not.toBe(200)
  })

  it("accepts a verified default team invitation at sign-in with its app and section limits", async () => {
    vi.stubEnv("VITEHUB_MEMBERS", "github-org:acme")
    stubGitHub({ id: 201, email: "Octo@Example.com", membership: 200 })
    const { auth, db, signInAccount } = await createConsoleAuth()
    const { id, teamId, stored } = await waitingInvitation(auth(), 201)
    const projects = createConsoleProjectStore(db, "s".repeat(64), teamId)
    const shop = await projects.create({ createdBy: "owner", url: "https://shop.example.com" })
    await projects.create({ createdBy: "owner", url: "https://other.example.com" })
    await writeInvitationApps(db, id, [shop!.id], { [shop!.id]: ["logs:read"] })
    vi.stubEnv("VITEHUB_CONSOLE_DEFAULT_TEAM", teamId)
    vi.stubEnv("VITEHUB_CONSOLE_AUTO_ACCEPT_INVITES", "true")

    const account = await signInAccount()
    expect(account.teamId).toBe(teamId)
    expect(await stored()).toMatchObject({ status: "accepted" })
    expect(account.roles).toEqual(["member"])
    expect(account.projects).toEqual([{ ...shop, memberSections: ["logs:read"] }])
    expect(account.defaultTeamInvitation).toBeUndefined()
  })

  it("uses the verified email and the invited role with Worker settings", async () => {
    stubGitHub({ id: 206, email: "octo@example.com", membership: 200 })
    const { auth, signInAccount } = await createConsoleAuth()
    const { teamId } = await waitingInvitation(auth(), "Octo@Example.com", { role: "admin" })
    await runWithActiveCloudflareEnv({ VITEHUB_CONSOLE_DEFAULT_TEAM: teamId, VITEHUB_CONSOLE_AUTO_ACCEPT_INVITES: "true" }, async () => {
      expect(await signInAccount()).toMatchObject({ teamId, roles: ["admin"] })
    })
  })

  it.each([
    { reason: "a different email", email: "other@example.com" },
    { reason: "an unverified email", verified: false },
    { reason: "an expired invitation", expiresAt: new Date(1) },
    { reason: "a canceled invitation", status: "canceled" },
    { reason: "a different default team", team: "another" },
    { reason: "no default team", team: "" },
  ])("does not auto-accept with $reason", async ({ team, email, expiresAt, status, verified }) => {
    stubGitHub({ id: 201, email: "octo@example.com", membership: 200, verified })
    const { auth, signInAccount } = await createConsoleAuth()
    const { teamId, stored } = await waitingInvitation(auth(), email ?? "octo@example.com", { expiresAt, status })
    vi.stubEnv("VITEHUB_CONSOLE_DEFAULT_TEAM", team ?? teamId)
    vi.stubEnv("VITEHUB_CONSOLE_AUTO_ACCEPT_INVITES", "true")
    expect((await signInAccount()).teams.map(team => team.name)).toEqual([])
    expect((await stored())?.status).not.toBe("accepted")
  })

  it("keeps a direct invitation link for the recipient to accept", async () => {
    stubGitHub({ id: 201, email: "octo@example.com", membership: 200 })
    const { auth } = await createConsoleAuth()
    const { id, teamId, stored } = await waitingInvitation(auth(), 201)
    vi.stubEnv("VITEHUB_CONSOLE_DEFAULT_TEAM", teamId)
    vi.stubEnv("VITEHUB_CONSOLE_AUTO_ACCEPT_INVITES", "true")
    const { cookie } = await githubSignIn(auth(), `/invite/${id}`)
    expect(await stored()).toMatchObject({ status: "pending" })
    expect((await accept(auth(), cookie, id)).status).toBe(200)
  })

  it("leaves an invitation pending when the sign-in fails", async () => {
    vi.stubEnv("VITEHUB_MEMBERS", "github-org:acme")
    const { auth } = await createConsoleAuth()
    const { teamId, stored } = await waitingInvitation(auth(), "octo@example.com")
    vi.stubEnv("VITEHUB_CONSOLE_DEFAULT_TEAM", teamId)
    vi.stubEnv("VITEHUB_CONSOLE_AUTO_ACCEPT_INVITES", "true")
    stubGitHub({ id: 205, email: "octo@example.com", membership: 404 })
    expect((await githubSignIn(auth())).error).toBe("AUTH_NOT_MEMBER")
    expect(await stored()).toMatchObject({ status: "pending" })
  })

  it("opens the configured team only after the person accepts its invitation", async () => {
    vi.stubEnv("VITEHUB_MEMBERS", "github-org:acme")
    stubGitHub({ id: 201, email: "octo@example.com", membership: 200 })
    const { auth, db, signInAccount } = await createConsoleAuth()
    const { id, teamId } = await waitingInvitation(auth(), 201)
    vi.stubEnv("VITEHUB_CONSOLE_DEFAULT_TEAM", teamId)
    const first = await signInAccount()
    expect(first.defaultTeamInvitation).toEqual({ id, teamName: "Acme" })
    expect(first.teams).toEqual([])
    expect(first.teamId).toBeUndefined()
    const { adapter } = await auth().$context
    for (const slug of ["studio", "shop"]) {
      const other = await adapter.create<Record<string, unknown>, { id: string }>({ model: "organization", data: { createdAt: new Date(), name: slug, slug } })
      await adapter.create({ model: "member", data: { createdAt: new Date(), userId: first.user.id, organizationId: other.id, role: "member" } })
    }
    const before = await signInAccount()
    expect(before.teamId).toBeDefined()
    expect(await acceptConsoleInvitation(db, id, first.user.id)).toMatchObject({ team: { id: teamId } })
    expect(await signInAccount()).toMatchObject({ teamId, roles: ["member"] })

    vi.stubEnv("VITEHUB_CONSOLE_DEFAULT_TEAM", "")
    expect((await signInAccount()).teamId).toBe(before.teamId)
  })

  it("binds when a passkey account links GitHub", async () => {
    stubGitHub({ id: 203, email: "octo@example.com", membership: 200 })
    const { auth } = await createConsoleAuth()
    const { id, stored } = await waitingInvitation(auth(), 203)
    const { internalAdapter } = await auth().$context
    const passkeyUser = await internalAdapter.createUser({ email: "p1@passkey.invalid", emailVerified: false, name: "Passkey person" }, { method: "passkey" })
    const session = await internalAdapter.createSession(passkeyUser.id)
    const secret = "console-members-gate-tests-secret-1234567890"
    const signature = createHmac("sha256", secret).update(session.token).digest("base64")
    const cookie = `__Secure-better-auth.session_token=${encodeURIComponent(`${session.token}.${signature}`)}`
    const start = await auth().handler(new Request(`${origin}/api/auth/link-social`, {
      body: JSON.stringify({ provider: "github", callbackURL: "/" }),
      headers: { "content-type": "application/json", cookie, origin },
      method: "POST",
    }))
    expect(start.status).toBe(200)
    const { url } = await start.json() as { url: string }
    const callback = await auth().handler(new Request(`${origin}/api/auth/callback/github?code=code&state=${new URL(url).searchParams.get("state")}`, { headers: { cookie: cookieHeader(start) } }))
    expect(callback.status).toBe(302)

    expect((await stored())?.email).toBe("octo@example.com")
    expect((await accept(auth(), cookie, id)).status).toBe(200)
  })
})

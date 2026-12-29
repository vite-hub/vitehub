import { memoryAdapter } from "better-auth/adapters/memory"
import { admin, magicLink } from "better-auth/plugins"
import { afterEach, describe, expect, it, vi } from "vitest"

import type { BetterAuthPlugin } from "better-auth"

import { defineAuth } from "../src/index.ts"
import { createAuthConsole } from "../src/console-runtime.ts"
import { createAuthForRequest, resetAuth } from "../src/internal/server.ts"
import { stateless } from "../src/presets.ts"
import { defineFixedAuth } from "./fixed-auth.ts"
import { authRequest, cookieHeader, memoryTables, signUpRequest, socialOAuth, stubGitHub } from "./support/http.ts"

const origin = "https://app.example.com"
const github = { clientId: "client", clientSecret: "secret" }

type Auth = ReturnType<typeof createAuthForRequest>

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  resetAuth()
})

function createMembersAuth(options: { plugins?: BetterAuthPlugin[] } = {}) {
  const db = memoryTables({ openSignUps: true })
  const definition = defineFixedAuth({
    database: memoryAdapter(db),
    emailAndPassword: { enabled: true },
    socialProviders: { github },
    plugins: options.plugins ?? [],
  })
  return { db, definition, auth: () => createAuthForRequest(definition, new Request(origin)) }
}

async function githubSignIn(auth: Auth) {
  const { start, callback, authorizeURL, error } = await socialOAuth(request => auth.handler(request), origin, { errorCallbackURL: "/sign-in" })
  expect(start.status).toBe(200)
  expect(callback.status).toBe(302)
  return { callback, authorizeURL, error }
}

async function sessionOf(auth: Auth, response: Response) {
  const session = await auth.handler(authRequest(origin, "get-session", undefined, { cookie: cookieHeader(response) }))
  return await session.json() as { user: { email: string } } | null
}

function signUp(auth: Auth, email: string) {
  return auth.handler(signUpRequest(origin, { email, name: email, password: "correct-horse-battery" }))
}

describe("VITEHUB_MEMBERS", () => {
  it.each([false, true])("keeps an existing accountless user when linking their first account (admin: %s)", async (isAdmin) => {
    vi.stubEnv("VITEHUB_MEMBERS", "github:1")
    const { db, auth } = createMembersAuth({ plugins: [admin()] })
    const context = await auth().$context
    const user = await context.internalAdapter.createUser({ email: "existing@example.com", name: "Existing", emailVerified: true, role: isAdmin ? "admin" : "user" }, { method: "admin" })
    await context.internalAdapter.createAccount({ userId: user.id, providerId: "github", accountId: "2" })
    expect(await context.internalAdapter.findUserById(user.id)).not.toBeNull()
    expect(db.account).toHaveLength(1)
  })

  it("removes only a new refused magic-link user and preserves an existing user", async () => {
    vi.stubEnv("VITEHUB_MEMBERS", "github:1")
    let link = ""
    const { db, auth } = createMembersAuth({ plugins: [magicLink({ sendMagicLink: async ({ url }) => { link = url } })] })
    const context = await auth().$context
    await context.internalAdapter.createUser({ email: "existing@example.com", name: "Existing", emailVerified: true }, { method: "admin" })
    for (const email of ["stranger@example.com", "existing@example.com"]) {
      const start = await auth().handler(new Request(`${origin}/api/auth/sign-in/magic-link`, {
        method: "POST", headers: { "content-type": "application/json", origin }, body: JSON.stringify({ email }),
      }))
      expect(start.status).toBe(200)
      const response = await auth().handler(new Request(link))
      expect(response.status).toBe(403)
      expect(await response.json()).toMatchObject({ code: "AUTH_NOT_MEMBER" })
      expect(db.user!.map(user => user.email)).toEqual(["existing@example.com"])
      expect(db.session).toHaveLength(0)
    }
  })

  it("lets a listed GitHub account sign up, and refuses another one without keeping its user", async () => {
    vi.stubEnv("VITEHUB_MEMBERS", "github:22072217")
    const { db, auth } = createMembersAuth()

    stubGitHub({ id: 22072217, email: "ada@example.com" })
    const member = await githubSignIn(auth())
    expect(member.error).toBeNull()
    expect(await sessionOf(auth(), member.callback)).toMatchObject({ user: { email: "ada@example.com" } })

    stubGitHub({ id: 1, email: "eve@example.com" })
    const stranger = await githubSignIn(auth())
    expect(stranger.error).toBe("AUTH_NOT_MEMBER")
    expect(stranger.callback.headers.get("location")).toContain("/sign-in?")
    expect(db.user!.map(user => user.email)).toEqual(["ada@example.com"])
    expect(db.account).toHaveLength(1)
  })

  it.each([["ada@example.com"], ["@example.com"]])("lets in the verified email %s", async (entry) => {
    vi.stubEnv("VITEHUB_MEMBERS", entry)
    const { auth } = createMembersAuth()
    stubGitHub({ id: 22072217, email: "ada@example.com" })
    expect((await githubSignIn(auth())).error).toBeNull()
  })

  it("does not count an email that the provider did not verify", async () => {
    vi.stubEnv("VITEHUB_MEMBERS", "ada@example.com")
    const { db, auth } = createMembersAuth()

    const response = await signUp(auth(), "ada@example.com")

    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ code: "AUTH_NOT_MEMBER" })
    expect(db.session).toHaveLength(0)
  })

  it("refuses a password sign-up with an email that no entry lists, and creates no user", async () => {
    vi.stubEnv("VITEHUB_MEMBERS", "ada@example.com")
    const { db, auth } = createMembersAuth()

    const response = await signUp(auth(), "eve@example.com")

    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ code: "AUTH_NOT_MEMBER" })
    expect(db.user).toHaveLength(0)
  })

  it("lets in an active member of a GitHub organization, and asks GitHub for read:org", async () => {
    vi.stubEnv("VITEHUB_MEMBERS", "github-org:acme")
    const { db, auth } = createMembersAuth()

    stubGitHub({ id: 22072217, email: "ada@example.com", orgs: { acme: 200 } })
    const member = await githubSignIn(auth())
    expect(member.error).toBeNull()
    expect(member.authorizeURL.searchParams.get("scope")?.split(" ")).toContain("read:org")

    stubGitHub({ id: 1, email: "eve@example.com", orgs: { other: 200 } })
    expect((await githubSignIn(auth())).error).toBe("AUTH_NOT_MEMBER")
    expect(db.user).toHaveLength(1)
  })

  it("refuses an organization sign-up before Better Auth stores the GitHub account", async () => {
    vi.stubEnv("VITEHUB_MEMBERS", "github-org:acme")
    const db = memoryTables()
    const storedAccounts = vi.fn()
    const definition = defineFixedAuth({
      database: memoryAdapter(db),
      socialProviders: { github },
      databaseHooks: { account: { create: { after: async (account) => { storedAccounts(account.accountId) } } } },
    })
    stubGitHub({ id: 8, email: "eve@example.com", orgs: { other: 200 } })

    expect((await githubSignIn(createAuthForRequest(definition, new Request(origin)))).error).toBe("AUTH_NOT_MEMBER")
    expect(storedAccounts).not.toHaveBeenCalled()
    expect(db.user).toHaveLength(0)
    expect(db.account).toHaveLength(0)
  })

  it("refuses an organization sign-up while GitHub is down, and keeps no user", async () => {
    vi.stubEnv("VITEHUB_MEMBERS", "github-org:acme")
    const { db, auth } = createMembersAuth()
    stubGitHub({ id: 5, email: "ada@example.com", orgs: { acme: 503 } })

    expect((await githubSignIn(auth())).error).toBe("AUTH_GITHUB_UNAVAILABLE")
    expect(db.user).toHaveLength(0)
  })

  it("keeps the session of an organization member while GitHub is down, and fails the request", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    vi.stubEnv("VITEHUB_MEMBERS", "github-org:acme")
    stubGitHub({ id: 22072217, email: "ada@example.com", orgs: { acme: 200 } })
    const { db, auth } = createMembersAuth()
    const { callback } = await githubSignIn(auth())

    stubGitHub({ id: 22072217, email: "ada@example.com", orgs: { acme: 503 } })
    vi.advanceTimersByTime(300_001)
    const response = await auth().handler(new Request(`${origin}/api/auth/get-session`, { headers: { cookie: cookieHeader(callback) } }))

    expect(response.status).toBe(503)
    expect(db.session).toHaveLength(1)
  })

  it("refuses the next sign-in and ends the running session of a person removed from the list", async () => {
    vi.stubEnv("VITEHUB_MEMBERS", "github:22072217")
    stubGitHub({ id: 22072217, email: "ada@example.com" })
    const { db, auth } = createMembersAuth()
    const { callback } = await githubSignIn(auth())
    expect(await sessionOf(auth(), callback)).not.toBeNull()

    vi.stubEnv("VITEHUB_MEMBERS", "github:1")

    expect(await sessionOf(auth(), callback)).toBeNull()
    expect(db.session).toHaveLength(0)
    expect((await githubSignIn(auth())).error).toBe("AUTH_NOT_MEMBER")
  })

  it("always lets in the accounts of VITEHUB_ADMINS", async () => {
    vi.stubEnv("VITEHUB_MEMBERS", "ada@example.com")
    vi.stubEnv("VITEHUB_ADMINS", "github:22072217")
    stubGitHub({ id: 22072217, email: "owner@example.com" })
    const { auth } = createMembersAuth({ plugins: [admin()] })

    expect((await githubSignIn(auth())).error).toBeNull()
  })

  it("lets in the verified emails of VITEHUB_ADMINS", async () => {
    vi.stubEnv("VITEHUB_MEMBERS", "ada@example.com")
    vi.stubEnv("VITEHUB_ADMINS", "owner@example.com")
    stubGitHub({ id: 5, email: "owner@example.com" })
    const { auth } = createMembersAuth({ plugins: [admin()] })

    expect((await githubSignIn(auth())).error).toBeNull()
  })

  it("lets a user sign up when an app hook gives the admin role", async () => {
    vi.stubEnv("VITEHUB_MEMBERS", "ada@example.com")
    const db = memoryTables()
    const definition = defineFixedAuth({
      database: memoryAdapter(db),
      emailAndPassword: { enabled: true },
      plugins: [admin()],
      databaseHooks: { user: { create: { before: async user => ({ data: { ...user, role: user.email === "boss@example.com" ? "admin" : "user" } }) } } },
    })
    const auth = () => createAuthForRequest(definition, new Request(origin))

    expect((await signUp(auth(), "boss@example.com")).status).toBe(200)
    expect((await signUp(auth(), "eve@example.com")).status).toBe(403)
  })

  it("shows the list in the Auth Console without the emails", async () => {
    vi.stubEnv("VITEHUB_MEMBERS", "github:22072217, @acme.com, ada@example.com, grace@example.com")
    const { auth } = createMembersAuth()
    const [error, description] = await createAuthConsole(auth()).describe()
    expect(error).toBeUndefined()
    expect(description?.access).toContain("VITEHUB_MEMBERS lets only 2 emails, github:22072217, @acme.com, and the admins, sign up and sign in.")
  })

  it.each([
    ["octocat", /not an email, a domain/],
    ["github:octocat", /numeric account id/],
    ["email:ada@example.com", /email alone/],
    ["@", /domain entry/],
  ])("refuses the entry %s", (entry, message) => {
    vi.stubEnv("VITEHUB_MEMBERS", entry)
    expect(() => createMembersAuth().auth()).toThrow(expect.objectContaining({ code: "AUTH_MEMBERS_ENTRY_INVALID", message: expect.stringMatching(message) }))
  })

  it("needs a session store, because it ends the sessions of people who leave the list", () => {
    vi.stubEnv("VITEHUB_MEMBERS", "github:22072217")
    const definition = defineAuth(() => ({ preset: stateless(), socialProviders: { github }, secret: "vitehub-members-test-secret-4d1c9b7e2a" }))
    expect(() => createAuthForRequest(definition, new Request(origin))).toThrow(expect.objectContaining({ code: "AUTH_MEMBERS_SESSION_STORE_REQUIRED" }))
  })

  it("lets everyone in when the variable is not set", async () => {
    const { auth } = createMembersAuth()
    expect((await signUp(auth(), "eve@example.com")).status).toBe(200)
  })

  it("checks multiple GitHub organizations in parallel while preserving active-wins and outage error semantics", async () => {
    vi.stubEnv("VITEHUB_MEMBERS", "github-org:outage,github-org:acme,github-org:other")
    const { auth } = createMembersAuth()

    stubGitHub({ id: 91, email: "ada@example.com", orgs: { outage: 503, acme: 200, other: 404 } })
    expect((await githubSignIn(auth())).error).toBeNull()

    stubGitHub({ id: 92, email: "grace@example.com", orgs: { outage: 503, acme: 404, other: 404 } })
    expect((await githubSignIn(auth())).error).toBe("AUTH_GITHUB_UNAVAILABLE")

    stubGitHub({ id: 93, email: "eve@example.com", orgs: { outage: 404, acme: 404, other: 404 } })
    expect((await githubSignIn(auth())).error).toBe("AUTH_NOT_MEMBER")
  })
})

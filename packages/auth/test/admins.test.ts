import { memoryAdapter } from "better-auth/adapters/memory"
import { admin } from "better-auth/plugins"
import { createAccessControl } from "better-auth/plugins/access"
import { afterEach, describe, expect, it, vi } from "vitest"

import { defineAuth } from "../src/index.ts"
import { createAuthConsole } from "../src/console-runtime.ts"
import { createAuthForRequest, resetAuth } from "../src/internal/server.ts"
import { openSignUps } from "./open-sign-ups.ts"
import { defineFixedAuth } from "./fixed-auth.ts"
import { authRequest, cookieHeader, memoryStorage, memoryTables, roleOf, signUpRequest, socialOAuth, stubGitHub } from "./support/http.ts"

const origin = "https://app.example.com"
const github = { clientId: "client", clientSecret: "secret" }

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  resetAuth()
})

async function signUp(auth: ReturnType<typeof createAuthForRequest>, email: string) {
  await openSignUps(auth)
  const response = await auth.handler(signUpRequest(origin, { email, name: email, password: "correct-horse-battery" }))
  expect(response.status).toBe(200)
  const body: unknown = await response.json()
  return (body as { user: { id: string, role?: string } }).user
}

function authPost(auth: ReturnType<typeof createAuthForRequest>, path: string, body: object, ...cookies: Response[]) {
  return auth.handler(authRequest(origin, path, body, { cookie: cookieHeader(...cookies) }))
}

function signIn(auth: ReturnType<typeof createAuthForRequest>, email: string) {
  return authPost(auth, "sign-in/email", { email, password: "correct-horse-battery" })
}

async function githubOAuth(auth: ReturnType<typeof createAuthForRequest>, signedIn?: Response) {
  const { start, callback } = await socialOAuth(request => auth.handler(request), origin, {
    cookie: signedIn ? cookieHeader(signedIn) : undefined,
    path: signedIn ? "link-social" : "sign-in/social",
  })
  expect(start.status).toBe(200)
  expect(callback.status).toBe(302)
  expect(callback.headers.get("location")).not.toContain("error")
  return callback
}

async function sessionOf(auth: ReturnType<typeof createAuthForRequest>, ...responses: Response[]) {
  const session = await auth.handler(authRequest(origin, "get-session", undefined, { cookie: cookieHeader(...responses) }))
  expect(session.status).toBe(200)
  return await session.json() as { user: { role?: string } }
}

describe("VITEHUB_ADMINS", () => {
  it.each([undefined, "compact", "jwt", "jwe"] as const)("gives the admin role to a listed GitHub account on its first sign-in (cache: %s)", async (strategy) => {
    vi.stubEnv("VITEHUB_ADMINS", "github:22072217")
    stubGitHub({ id: 22072217, email: "owner@example.com" })
    const auth = createAuthForRequest(defineFixedAuth({
      emailAndPassword: { enabled: true },
      database: memoryAdapter(memoryTables()),
      session: { cookieCache: { enabled: strategy !== undefined, strategy } },
      socialProviders: { github },
      plugins: [admin()],
    }), new Request(origin))
    const response = await githubOAuth(auth)
    expect(await roleOf(auth, "owner@example.com")).toBe("admin")
    if (strategy) expect(response.headers.getSetCookie().some(cookie => cookie.includes("better-auth.session_data="))).toBe(true)
    expect((await sessionOf(auth, response)).user.role).toBe("admin")
  })

  it("does not give the role to a password sign-up with the admin's email", async () => {
    vi.stubEnv("VITEHUB_ADMINS", "github:22072217")
    const auth = createAuthForRequest(defineAuth({ emailAndPassword: { enabled: true }, socialProviders: { github }, plugins: [admin()] }), new Request(origin))
    expect((await signUp(auth, "owner@example.com")).role).toBe("user")
  })

  it("does not give the role to another GitHub account", async () => {
    vi.stubEnv("VITEHUB_ADMINS", "github:22072217")
    stubGitHub({ id: 1, email: "guest@example.com" })
    const auth = createAuthForRequest(defineAuth({ socialProviders: { github }, plugins: [admin()] }), new Request(origin))
    await githubOAuth(auth)
    expect(await roleOf(auth, "guest@example.com")).toBe("user")
  })

  it.each([undefined, "compact", "jwt", "jwe"] as const)("gives the role on the next sign-in when the entry is added later (cache: %s)", async (strategy) => {
    stubGitHub({ id: 22072217, email: "owner@example.com" })
    const definition = defineFixedAuth({
      database: memoryAdapter(memoryTables()),
      session: { cookieCache: { enabled: strategy !== undefined, strategy } },
      socialProviders: { github },
      plugins: [admin()],
    })
    const before = createAuthForRequest(definition, new Request(origin))
    const first = await githubOAuth(before)
    expect(await roleOf(before, "owner@example.com")).toBe("user")
    expect((await sessionOf(before, first)).user.role).toBe("user")
    vi.stubEnv("VITEHUB_ADMINS", "github:22072217")
    const after = createAuthForRequest(definition, new Request(origin))
    const response = await githubOAuth(after)
    expect(await roleOf(after, "owner@example.com")).toBe("admin")
    if (strategy) expect(response.headers.getSetCookie().some(cookie => cookie.includes("better-auth.session_data="))).toBe(true)
    expect((await sessionOf(after, response)).user.role).toBe("admin")
  })

  it.each([["compact", false], ["jwt", false], ["jwe", false], ["compact", true]] as const)("updates the active session after linking a listed account (cache: %s, chunked: %s)", async (strategy, chunked) => {
    vi.stubEnv("VITEHUB_ADMINS", "github:22072217")
    stubGitHub({ id: 22072217, email: "owner@example.com" })
    const auth = createAuthForRequest(defineFixedAuth({
      emailAndPassword: { enabled: true },
      database: memoryAdapter(memoryTables()),
      session: { cookieCache: { enabled: true, strategy } },
      socialProviders: { github },
      plugins: [admin()],
    }), new Request(origin))
    const user = await signUp(auth, "owner@example.com")
    if (chunked) await (await auth.$context).internalAdapter.updateUser(user.id, { name: "Owner".repeat(2000) })
    const signedIn = await signIn(auth, "owner@example.com")
    expect(signedIn.status).toBe(200)
    if (chunked) expect(signedIn.headers.getSetCookie().some(cookie => cookie.includes("better-auth.session_data.0="))).toBe(true)
    expect((await sessionOf(auth, signedIn)).user.role).toBe("user")
    const linked = await githubOAuth(auth, signedIn)
    expect(await roleOf(auth, "owner@example.com")).toBe("admin")
    expect((await sessionOf(auth, signedIn, linked)).user.role).toBe("admin")
  })

  it("gives the role when a listed account is linked to an existing user, and keeps other roles", async () => {
    vi.stubEnv("VITEHUB_ADMINS", "github:22072217")
    const ac = createAccessControl({ user: ["list"] })
    const roles = { owner: ac.newRole({ user: ["list"] }), editor: ac.newRole({}), member: ac.newRole({}) }
    const auth = createAuthForRequest(defineAuth({ emailAndPassword: { enabled: true }, plugins: [admin({ ac, roles, adminRoles: ["owner"], defaultRole: "member" })] }), new Request(origin))
    const user = await signUp(auth, "owner@example.com")
    const context = await auth.$context
    await context.internalAdapter.updateUser(user.id, { role: "member,editor" })
    await context.internalAdapter.linkAccount({ providerId: "github", accountId: "22072217", userId: user.id })
    expect(await roleOf(auth, "owner@example.com")).toBe("editor,owner")
  })

  it("shows the rule in the Auth Console", async () => {
    vi.stubEnv("VITEHUB_ADMINS", "github:22072217, google:1094")
    const auth = createAuthForRequest(defineAuth({ emailAndPassword: { enabled: true }, plugins: [admin()] }), new Request(origin))
    const [error, description] = await createAuthConsole(auth).describe()
    expect(error).toBeUndefined()
    expect(description?.access).toContain("VITEHUB_ADMINS gives the admin role to github:22072217, google:1094 on sign-in.")
  })

  describe("email entries", () => {
    function emailDefinition(sent: string[], options: { requireEmailVerification?: boolean, secondaryStorage?: boolean, cookieCache?: boolean, autoSignIn?: boolean } = {}) {
      return defineFixedAuth({
        database: memoryAdapter(memoryTables()),
        ...(options.secondaryStorage ? { secondaryStorage: memoryStorage().storage } : {}),
        emailAndPassword: { enabled: true, requireEmailVerification: options.requireEmailVerification ?? false },
        emailVerification: { autoSignInAfterVerification: options.autoSignIn ?? true, sendOnSignUp: true, sendVerificationEmail: async ({ url }) => void sent.push(url) },
        session: { cookieCache: { enabled: options.cookieCache ?? true } },
        socialProviders: { github },
        plugins: [admin()],
      })
    }

    function emailAuth(sent: string[], options?: Parameters<typeof emailDefinition>[1]) {
      return createAuthForRequest(emailDefinition(sent, options), new Request(origin))
    }

    async function verify(auth: ReturnType<typeof createAuthForRequest>, link: string, ...signedIn: Response[]) {
      const url = new URL(link)
      url.searchParams.delete("callbackURL")
      const response = await auth.handler(new Request(url, { headers: { cookie: cookieHeader(...signedIn) } }))
      expect(response.status).toBeLessThan(400)
      return response
    }

    it("does not give the role to an unverified password sign-up with the listed email", async () => {
      vi.stubEnv("VITEHUB_ADMINS", "Owner@Example.com")
      const auth = emailAuth([])
      expect((await signUp(auth, "owner@example.com")).role).toBe("user")
      expect(await roleOf(auth, "owner@example.com")).toBe("user")
    })

    it("gives the role when the listed email is verified, and the session shows it", async () => {
      vi.stubEnv("VITEHUB_ADMINS", "owner@example.com")
      const sent: string[] = []
      const auth = emailAuth(sent, { requireEmailVerification: true })
      await signUp(auth, "owner@example.com")
      expect(await roleOf(auth, "owner@example.com")).toBe("user")
      const verified = await verify(auth, sent.at(-1)!)
      expect(await roleOf(auth, "owner@example.com")).toBe("admin")
      expect((await sessionOf(auth, verified)).user.role).toBe("admin")
    })

    it.each([
      { secondaryStorage: false, cookieCache: true, autoSignIn: true },
      { secondaryStorage: true, cookieCache: true, autoSignIn: true },
      { secondaryStorage: true, cookieCache: false, autoSignIn: true },
      { secondaryStorage: true, cookieCache: true, autoSignIn: false },
    ])("updates the active session after verification (%j)", async (options) => {
      vi.stubEnv("VITEHUB_ADMINS", "owner@example.com")
      const sent: string[] = []
      const auth = emailAuth(sent, options)
      await signUp(auth, "owner@example.com")
      const signedIn = await signIn(auth, "owner@example.com")
      expect((await sessionOf(auth, signedIn)).user.role).toBe("user")
      const verified = await verify(auth, sent.at(-1)!, signedIn)
      expect(await roleOf(auth, "owner@example.com")).toBe("admin")
      expect((await sessionOf(auth, signedIn, verified)).user.role).toBe("admin")
    })

    it("does not grant the role when an operator starts an impersonation", async () => {
      const sent: string[] = []
      const definition = emailDefinition(sent)
      const before = createAuthForRequest(definition, new Request(origin))
      const target = await signUp(before, "owner@example.com")
      await verify(before, sent.at(-1)!)
      const operator = await signUp(before, "operator@example.com")
      await (await before.$context).internalAdapter.updateUser(operator.id, { role: "admin" })

      vi.stubEnv("VITEHUB_ADMINS", "owner@example.com")
      const auth = createAuthForRequest(definition, new Request(origin))
      const signedIn = await signIn(auth, "operator@example.com")
      const impersonated = await authPost(auth, "admin/impersonate-user", { userId: target.id }, signedIn)
      expect(impersonated.status).toBe(200)
      expect(await roleOf(auth, "owner@example.com")).toBe("user")
      expect((await sessionOf(auth, impersonated)).user.role).toBe("user")
    })

    it("keeps an explicit demotion until the listed user signs in again", async () => {
      vi.stubEnv("VITEHUB_ADMINS", "owner@example.com,operator@example.com")
      const sent: string[] = []
      const auth = emailAuth(sent)
      const owner = await signUp(auth, "owner@example.com")
      await verify(auth, sent.at(-1)!)
      await signUp(auth, "operator@example.com")
      const operator = await verify(auth, sent.at(-1)!)

      const demoted = await authPost(auth, "admin/set-role", { userId: owner.id, role: "user" }, operator)
      expect(demoted.status).toBe(200)
      expect(await roleOf(auth, "owner@example.com")).toBe("user")
      const signedIn = await signIn(auth, "owner@example.com")
      expect((await sessionOf(auth, signedIn)).user.role).toBe("admin")
    })

    it("gives the role to a social sign-in whose provider verified the listed email", async () => {
      vi.stubEnv("VITEHUB_ADMINS", "owner@example.com")
      stubGitHub({ id: 5, email: "owner@example.com" })
      const auth = emailAuth([])
      const response = await githubOAuth(auth)
      expect(await roleOf(auth, "owner@example.com")).toBe("admin")
      expect((await sessionOf(auth, response)).user.role).toBe("admin")
    })

    it("does not give the role to another verified email", async () => {
      vi.stubEnv("VITEHUB_ADMINS", "owner@example.com")
      stubGitHub({ id: 5, email: "guest@example.com" })
      const auth = emailAuth([])
      await githubOAuth(auth)
      expect(await roleOf(auth, "guest@example.com")).toBe("user")
    })

    it("counts the emails in the Auth Console note", async () => {
      vi.stubEnv("VITEHUB_ADMINS", "github:22072217, owner@example.com")
      const auth = createAuthForRequest(defineAuth({ emailAndPassword: { enabled: true }, plugins: [admin()] }), new Request(origin))
      const [error, description] = await createAuthConsole(auth).describe()
      expect(error).toBeUndefined()
      expect(description?.access).toContain("VITEHUB_ADMINS gives the admin role to github:22072217, 1 verified email on sign-in.")
    })
  })

  it("needs Better Auth's admin() plugin, which stores the role", () => {
    vi.stubEnv("VITEHUB_ADMINS", "github:22072217")
    expect(() => createAuthForRequest(defineAuth({ emailAndPassword: { enabled: true } }), new Request(origin))).toThrow(/AUTH_C0051|admin\(\)/)
  })

  it.each([
    ["email:owner@example.com", /without a prefix/],
    ["credential:owner@example.com", /without a prefix/],
    ["github:onmax", /numeric account id/],
    ["github", /no provider or no account id/],
  ])("refuses the entry %s", (entry, message) => {
    vi.stubEnv("VITEHUB_ADMINS", entry)
    expect(() => createAuthForRequest(defineAuth({ plugins: [admin()] }), new Request(origin))).toThrow(message)
  })

  it("changes nothing when the variable is not set", async () => {
    const auth = createAuthForRequest(defineAuth({ emailAndPassword: { enabled: true }, plugins: [admin()] }), new Request(origin))
    expect((await signUp(auth, "owner@example.com")).role).toBe("user")
  })
})

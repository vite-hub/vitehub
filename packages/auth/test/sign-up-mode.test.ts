import { createAuthEndpoint } from "better-auth/api"
import { admin, anonymous, magicLink, organization } from "better-auth/plugins"
import type { BetterAuthPlugin } from "better-auth"
import { afterEach, describe, expect, it, vi } from "vitest"

import { createAuthConsole } from "../src/console-runtime.ts"
import { defineAuth } from "../src/index.ts"
import { createAuthForRequest, resetAuth } from "../src/internal/server.ts"
import { readSignUpMode, writeSignUpMode } from "../src/sign-up-mode.ts"

const origin = "https://app.example.com"

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  resetAuth()
})

const verifiedSignUp: BetterAuthPlugin = {
  id: "test-verified-sign-up",
  endpoints: {
    verifiedSignUp: createAuthEndpoint("/test/verified-sign-up", { method: "POST" }, async (ctx) => {
      const body: { email: string } = ctx.body
      const user = await ctx.context.internalAdapter.createUser({ email: body.email, emailVerified: true, name: body.email }, { method: "test" })
      return ctx.json({ id: user.id })
    }),
  },
}

function makeAuth(options: { anonymous?: boolean, members?: string } = {}) {
  if (options.members) vi.stubEnv("VITEHUB_MEMBERS", options.members)
  return createAuthForRequest(defineAuth({
    emailAndPassword: { enabled: true },
    plugins: [admin(), organization(), verifiedSignUp, ...(options.anonymous ? [anonymous()] : [])],
  }), new Request(origin))
}

type Auth = ReturnType<typeof makeAuth>

function signUp(auth: Auth, email: string): Promise<Response> {
  return auth.handler(new Request(`${origin}/api/auth/sign-up/email`, {
    body: JSON.stringify({ email, name: email, password: "correct-horse-battery" }),
    headers: { "content-type": "application/json", origin },
    method: "POST",
  }))
}

function verifiedSignUpOf(auth: Auth, email: string): Promise<Response> {
  return auth.handler(new Request(`${origin}/api/auth/test/verified-sign-up`, {
    body: JSON.stringify({ email }),
    headers: { "content-type": "application/json", origin },
    method: "POST",
  }))
}

async function seed(auth: Auth): Promise<void> {
  await signUp(auth, "owner@example.com")
}

async function invite(auth: Auth, email: string, expiresAt = new Date(Date.now() + 86_400_000), status = "pending"): Promise<void> {
  const context = await auth.$context
  await context.adapter.create({ model: "invitation", data: { organizationId: "org-1", email, role: "member", status, expiresAt, inviterId: "owner", createdAt: new Date() } })
}

async function exists(auth: Auth, email: string): Promise<boolean> {
  return Boolean(await (await auth.$context).internalAdapter.findUserByEmail(email))
}

describe("sign-up mode", () => {
  it("does not gate an app without admin(), which has nobody to change the mode", async () => {
    const auth = createAuthForRequest(defineAuth({ emailAndPassword: { enabled: true } }), new Request(origin))
    expect((await signUp(auth, "owner@example.com")).status).toBe(200)
    expect((await signUp(auth, "guest@example.com")).status).toBe(200)
  })

  it("admits the first user of an empty database", async () => {
    const auth = makeAuth()
    expect((await signUp(auth, "owner@example.com")).status).toBe(200)
  })

  it("refuses a sign-up without an invitation", async () => {
    const auth = makeAuth()
    await seed(auth)
    const response = await signUp(auth, "guest@example.com")
    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ code: "AUTH_SIGN_UP_INVITATION_REQUIRED" })
    expect(await exists(auth, "guest@example.com")).toBe(false)
  })

  it("keeps sign-ups open in code on a seeded database", async () => {
    const auth = createAuthForRequest(defineAuth({
      signUpMode: "open",
      emailAndPassword: { enabled: true, requireEmailVerification: true },
      plugins: [admin(), organization()],
    }), new Request(origin))
    await seed(auth)
    expect((await signUp(auth, "guest@example.com")).status).toBe(200)
    expect(await exists(auth, "guest@example.com")).toBe(true)
  })

  it("keeps existing users signing in", async () => {
    const auth = makeAuth()
    await seed(auth)
    const response = await auth.handler(new Request(`${origin}/api/auth/sign-in/email`, {
      body: JSON.stringify({ email: "owner@example.com", password: "correct-horse-battery" }),
      headers: { "content-type": "application/json", origin },
      method: "POST",
    }))
    expect(response.status).toBe(200)
  })

  it("admits a pending invitation only for a verified email", async () => {
    const auth = makeAuth()
    await seed(auth)
    await invite(auth, "guest@example.com")
    expect((await signUp(auth, "guest@example.com")).status).toBe(403)
    expect((await verifiedSignUpOf(auth, "guest@example.com")).status).toBe(200)
    expect(await exists(auth, "guest@example.com")).toBe(true)
    expect((await verifiedSignUpOf(auth, "stranger@example.com")).status).toBe(403)
  })

  it("refuses an expired or accepted invitation", async () => {
    const auth = makeAuth()
    await seed(auth)
    await invite(auth, "late@example.com", new Date(Date.now() - 1000))
    await invite(auth, "used@example.com", new Date(Date.now() + 86_400_000), "accepted")
    for (const email of ["late@example.com", "used@example.com"]) {
      expect((await verifiedSignUpOf(auth, email)).status).toBe(403)
    }
  })

  it("admits anyone in open mode", async () => {
    const auth = makeAuth()
    await seed(auth)
    await writeSignUpMode(await auth.$context, "open")
    expect((await signUp(auth, "guest@example.com")).status).toBe(200)
    await writeSignUpMode(await auth.$context, "invite")
    expect(await readSignUpMode(await auth.$context)).toBe("invite")
    expect((await signUp(auth, "other@example.com")).status).toBe(403)
  })

  it("never blocks anonymous users", async () => {
    const auth = makeAuth({ anonymous: true })
    await seed(auth)
    const guest = await auth.handler(new Request(`${origin}/api/auth/sign-in/anonymous`, { headers: { origin }, method: "POST" }))
    expect(guest.status).toBe(200)
  })

  it("does not count anonymous users as the first user", async () => {
    const auth = makeAuth({ anonymous: true })
    await auth.handler(new Request(`${origin}/api/auth/sign-in/anonymous`, { headers: { origin }, method: "POST" }))
    expect((await signUp(auth, "owner@example.com")).status).toBe(200)
    expect((await signUp(auth, "guest@example.com")).status).toBe(403)
  })

  it("keeps VITEHUB_MEMBERS as the outer bound in open mode", async () => {
    const auth = makeAuth({ members: "github:1" })
    await seed(auth).catch(() => undefined)
    await writeSignUpMode(await auth.$context, "open")
    const response = await signUp(auth, "outsider@elsewhere.dev")
    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ code: "AUTH_NOT_MEMBER" })
  })

  it("admits a verified VITEHUB_ADMINS email", async () => {
    vi.stubEnv("VITEHUB_ADMINS", "boss@example.com")
    const auth = makeAuth()
    await seed(auth)
    expect((await verifiedSignUpOf(auth, "boss@example.com")).status).toBe(200)
    expect(await exists(auth, "boss@example.com")).toBe(true)
  })

  it("refuses a sign-up without an account when VITEHUB_ADMINS lists accounts", async () => {
    vi.stubEnv("VITEHUB_ADMINS", "github:1")
    const tokens: string[] = []
    const auth = createAuthForRequest(defineAuth({
      emailAndPassword: { enabled: true },
      plugins: [admin(), organization(), magicLink({ sendMagicLink: ({ token }) => void tokens.push(token) })],
    }), new Request(origin))
    await signUp(auth, "owner@example.com")
    await auth.handler(new Request(`${origin}/api/auth/sign-in/magic-link`, {
      body: JSON.stringify({ email: "stranger@example.com" }),
      headers: { "content-type": "application/json", origin },
      method: "POST",
    }))
    const response = await auth.handler(new Request(`${origin}/api/auth/magic-link/verify?token=${tokens[0]}&callbackURL=/`, { headers: { origin } }))
    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ code: "AUTH_SIGN_UP_INVITATION_REQUIRED" })
    expect(await exists(auth, "stranger@example.com")).toBe(false)
  })

  it("admits only the GitHub account that VITEHUB_ADMINS lists", async () => {
    vi.stubEnv("VITEHUB_ADMINS", "github:22072217")
    let profile = { id: 1, email: "stranger@example.com" }
    vi.stubGlobal("fetch", async (input: Request | string | URL) => {
      const url = input instanceof Request ? input.url : String(input)
      if (url.startsWith("https://github.com/login/oauth/access_token")) return Response.json({ access_token: "token", token_type: "bearer", scope: "read:user,user:email" })
      if (url === "https://api.github.com/user") return Response.json({ id: profile.id, login: "someone", name: "Someone", email: profile.email, avatar_url: "" })
      if (url === "https://api.github.com/user/emails") return Response.json([{ email: profile.email, primary: true, verified: true, visibility: "public" }])
      throw new Error(`Unexpected fetch ${url}`)
    })
    const auth = createAuthForRequest(defineAuth({
      emailAndPassword: { enabled: true },
      socialProviders: { github: { clientId: "client", clientSecret: "secret" } },
      plugins: [admin(), organization()],
    }), new Request(origin))
    await seed(auth)
    const githubSignIn = async () => {
      const start = await auth.handler(new Request(`${origin}/api/auth/sign-in/social`, {
        body: JSON.stringify({ provider: "github", callbackURL: "/" }),
        headers: { "content-type": "application/json", origin },
        method: "POST",
      }))
      const { url } = await start.json() as { url: string }
      const state = new URL(url).searchParams.get("state")
      const cookie = start.headers.getSetCookie().map(value => value.split(";")[0]).join("; ")
      return await auth.handler(new Request(`${origin}/api/auth/callback/github?code=code&state=${state}`, { headers: { cookie } }))
    }

    expect((await githubSignIn()).headers.get("location")).toContain("error")
    expect(await exists(auth, "stranger@example.com")).toBe(false)

    profile = { id: 22072217, email: "owner-github@example.com" }
    expect((await githubSignIn()).headers.get("location")).not.toContain("error")
    expect(await exists(auth, "owner-github@example.com")).toBe(true)
  })

  it("lets only an app admin change the mode in the Console", async () => {
    const auth = makeAuth()
    const consoleApi = createAuthConsole(auth, {})
    await seed(auth)
    const cookie = async (email: string) => {
      const response = await signUp(auth, email)
      return response.headers.getSetCookie().map(value => value.split(";")[0]).join("; ")
    }
    const ownerSession = await auth.handler(new Request(`${origin}/api/auth/sign-in/email`, {
      body: JSON.stringify({ email: "owner@example.com", password: "correct-horse-battery" }),
      headers: { "content-type": "application/json", origin },
      method: "POST",
    }))
    const ownerCookie = ownerSession.headers.getSetCookie().map(value => value.split(";")[0]).join("; ")
    const context = await auth.$context
    const owner = await context.internalAdapter.findUserByEmail("owner@example.com")
    await context.internalAdapter.updateUser(owner!.user.id, { role: "admin" })
    await writeSignUpMode(context, "open")
    const guestCookie = await cookie("member@example.com")
    await writeSignUpMode(context, "invite")

    const [refused] = await consoleApi.setSignUpMode("open", new Request(origin, { headers: { cookie: guestCookie } }))
    expect(refused?.code).toBe("AUTH_CONSOLE_FORBIDDEN")
    expect(await readSignUpMode(context)).toBe("invite")

    const [error, data] = await consoleApi.setSignUpMode("open", new Request(origin, { headers: { cookie: ownerCookie } }))
    expect(error).toBeUndefined()
    expect(data).toEqual({ mode: "open" })
    const [, description] = await consoleApi.describe(new Request(origin, { headers: { cookie: ownerCookie } }))
    expect(description?.signUps).toMatchObject({ mode: "open", invitations: true, edit: { enabled: true } })
  })
})

import { admin, anonymous } from "better-auth/plugins"
import { afterEach, describe, expect, it, vi } from "vitest"

import { defineAuth } from "../src/index.ts"
import { adminClaimHash, createAdminClaimCode } from "../src/admin-claim-code.ts"
import { createAuthConsole } from "../src/console-runtime.ts"
import { createAuthForRequest, createBetterAuthOptions, resetAuth } from "../src/internal/server.ts"
import { openSignUps } from "./open-sign-ups.ts"

const origin = "https://app.example.com"

afterEach(() => {
  vi.unstubAllEnvs()
  resetAuth()
})

type Auth = ReturnType<typeof createAuthForRequest>

async function signUp(auth: Auth, email: string): Promise<string> {
  await openSignUps(auth)
  const response = await auth.handler(new Request(`${origin}/api/auth/sign-up/email`, {
    body: JSON.stringify({ email, name: email, password: "correct-horse-battery" }),
    headers: { "content-type": "application/json", origin },
    method: "POST",
  }))
  expect(response.status).toBe(200)
  return response.headers.getSetCookie().map(value => value.split(";")[0]).join("; ")
}

async function roleOf(auth: Auth, email: string): Promise<unknown> {
  const found = await (await auth.$context).internalAdapter.findUserByEmail(email)
  return found ? Reflect.get(found.user, "role") : undefined
}

function firstAdminAuth(options: { cookieCache?: boolean, adminUserIds?: string[] } = {}) {
  return createAuthForRequest(defineAuth({
    emailAndPassword: { enabled: true },
    firstUserAdmin: true,
    plugins: [admin({ adminUserIds: options.adminUserIds })],
    ...(options.cookieCache ? { session: { cookieCache: { enabled: true } } } : {}),
  }), new Request(origin))
}

describe("firstUserAdmin", () => {
  it("gives the admin role to the first user only", async () => {
    const auth = firstAdminAuth()
    await signUp(auth, "owner@example.com")
    await signUp(auth, "guest@example.com")
    expect(await roleOf(auth, "owner@example.com")).toBe("admin")
    expect(await roleOf(auth, "guest@example.com")).toBe("user")
  })

  it("does not give the role again after the first admin is gone", async () => {
    const auth = firstAdminAuth()
    await signUp(auth, "owner@example.com")
    await signUp(auth, "guest@example.com")
    const context = await auth.$context
    const owner = await context.internalAdapter.findUserByEmail("owner@example.com")
    await context.internalAdapter.updateUser(owner!.user.id, { role: "user" })
    await signUp(auth, "later@example.com")
    expect(await roleOf(auth, "later@example.com")).toBe("user")
  })

  it("does not count anonymous users", async () => {
    const auth = createAuthForRequest(defineAuth({
      emailAndPassword: { enabled: true },
      firstUserAdmin: true,
      plugins: [admin(), anonymous()],
    }), new Request(origin))
    const guest = await auth.handler(new Request(`${origin}/api/auth/sign-in/anonymous`, { headers: { origin }, method: "POST" }))
    expect(guest.status).toBe(200)
    await signUp(auth, "owner@example.com")
    expect(await roleOf(auth, "owner@example.com")).toBe("admin")
  })

  it("keeps VITEHUB_MEMBERS for the first sign-up", async () => {
    vi.stubEnv("VITEHUB_MEMBERS", "github:1")
    const auth = firstAdminAuth()
    const outsider = await auth.handler(new Request(`${origin}/api/auth/sign-up/email`, {
      body: JSON.stringify({ email: "outsider@elsewhere.dev", name: "Outsider", password: "correct-horse-battery" }),
      headers: { "content-type": "application/json", origin },
      method: "POST",
    }))
    expect(outsider.status).toBe(403)
    expect(await roleOf(auth, "outsider@elsewhere.dev")).toBeUndefined()
  })

  it("puts the admin role in the cached session of the first sign-up", async () => {
    const auth = firstAdminAuth({ cookieCache: true })
    const cookie = await signUp(auth, "owner@example.com")
    const session = await auth.handler(new Request(`${origin}/api/auth/get-session`, { headers: { cookie } }))
    expect(await session.json()).toMatchObject({ user: { role: "admin" } })
  })

  it("is off when the app names its admins", async () => {
    vi.stubEnv("VITEHUB_ADMINS", "github:22072217")
    const withEnv = firstAdminAuth()
    await signUp(withEnv, "owner@example.com")
    expect(await roleOf(withEnv, "owner@example.com")).toBe("user")
    resetAuth()
    vi.unstubAllEnvs()

    vi.stubEnv("VITEHUB_ADMIN_CLAIM", await adminClaimHash(createAdminClaimCode()))
    const withClaim = firstAdminAuth()
    await signUp(withClaim, "owner@example.com")
    expect(await roleOf(withClaim, "owner@example.com")).toBe("user")
    resetAuth()
    vi.unstubAllEnvs()

    const withIds = firstAdminAuth({ adminUserIds: ["someone"] })
    await signUp(withIds, "owner@example.com")
    expect(await roleOf(withIds, "owner@example.com")).toBe("user")
  })

  it("stays off without the option", async () => {
    const auth = createAuthForRequest(defineAuth({ emailAndPassword: { enabled: true }, plugins: [admin()] }), new Request(origin))
    await signUp(auth, "owner@example.com")
    expect(await roleOf(auth, "owner@example.com")).toBe("user")
  })

  it("fails without admin()", () => {
    const definition = defineAuth({ emailAndPassword: { enabled: true }, firstUserAdmin: true })
    expect(() => createBetterAuthOptions(definition)).toThrow(/unset `firstUserAdmin`/)
  })

  it("lists the rule in the Console access notes", async () => {
    const auth = firstAdminAuth()
    const [error, description] = await createAuthConsole(auth).describe()
    expect(error).toBeUndefined()
    expect(description?.access).toContain("firstUserAdmin gives the admin role to the first user of an empty database.")
  })
})

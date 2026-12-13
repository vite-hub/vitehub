import { betterAuth } from "better-auth"
import { afterEach, describe, expect, it, vi } from "vitest"

import { defineAuth } from "../src/definition.ts"
import { resolveAuthOptions } from "../src/runtime-options.ts"

const origin = "https://app.example.com"
const body = { email: "ada@example.com", name: "Ada", password: "correct-horse-battery-staple" }

async function signUpCookies(definition: ReturnType<typeof defineAuth>): Promise<string[]> {
  const request = new Request(`${origin}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin },
    body: JSON.stringify(body),
  })
  const auth = betterAuth(resolveAuthOptions(definition, { request: request.clone() }).providerOptions)
  const response = await auth.handler(request)
  expect(response.status).toBe(200)
  return response.headers.getSetCookie()
}

const sessionCookie = (cookies: string[]) => cookies.find(cookie => cookie.includes("session_token="))

afterEach(() => {
  delete process.versions.webcontainer
  vi.restoreAllMocks()
})

describe("Auth session cookies in a WebContainer", () => {
  it("keeps HttpOnly outside a WebContainer", async () => {
    const definition = defineAuth({ database: "memory", emailAndPassword: { enabled: true } })
    expect(resolveAuthOptions(definition).providerOptions.advanced?.defaultCookieAttributes?.httpOnly).toBeUndefined()
    expect(sessionCookie(await signUpCookies(definition))).toMatch(/HttpOnly/i)
  })

  it("clears HttpOnly inside a WebContainer, keeps other attributes, and reports it once", async () => {
    process.versions.webcontainer = "1"
    const info = vi.spyOn(console, "info").mockImplementation(() => {})
    const definition = defineAuth({
      database: "memory",
      emailAndPassword: { enabled: true },
      advanced: { defaultCookieAttributes: { sameSite: "strict" } },
    })
    expect(resolveAuthOptions(definition).providerOptions.advanced?.defaultCookieAttributes).toMatchObject({ httpOnly: false, sameSite: "strict" })
    const cookie = sessionCookie(await signUpCookies(definition))
    expect(cookie).toBeDefined()
    expect(cookie).not.toMatch(/HttpOnly/i)
    expect(cookie).toMatch(/SameSite=Strict/i)
    expect(resolveAuthOptions(defineAuth({})).providerOptions.advanced?.defaultCookieAttributes?.httpOnly).toBe(false)
    expect(info.mock.calls.filter(([message]) => String(message).includes("HttpOnly"))).toHaveLength(1)
  })

  it("keeps an explicit httpOnly from the Auth Definition", async () => {
    process.versions.webcontainer = "1"
    vi.spyOn(console, "info").mockImplementation(() => {})
    const definition = defineAuth({
      database: "memory",
      emailAndPassword: { enabled: true },
      advanced: { defaultCookieAttributes: { httpOnly: true } },
    })
    expect(resolveAuthOptions(definition).providerOptions.advanced?.defaultCookieAttributes?.httpOnly).toBe(true)
    expect(sessionCookie(await signUpCookies(definition))).toMatch(/HttpOnly/i)
  })
})

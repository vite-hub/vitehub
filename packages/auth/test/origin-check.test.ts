import { memoryAdapter } from "better-auth/adapters/memory"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

import { handleAuthRequest, resetAuth } from "../src/internal/server.ts"
import { defineFixedAuth } from "./fixed-auth.ts"

const origin = "https://app.example.com"
const secret = "abcdefghijklmnopqrstuvwxyz0123456789"

beforeEach(() => {
  vi.stubEnv("TEST", "true")
})

afterEach(() => {
  resetAuth()
  vi.unstubAllEnvs()
})

function definition(options: { advanced?: { disableOriginCheck: boolean } } = {}) {
  const db: Record<string, unknown[]> = { account: [], session: [], user: [], verification: [] }
  return defineFixedAuth({ appName: "ViteHub", emailAndPassword: { enabled: true }, database: memoryAdapter(db), secret, ...options })
}

function signUp(auth: ReturnType<typeof definition>, from: string, email = "owner@example.com") {
  return handleAuthRequest(auth, new Request(`${origin}/api/auth/sign-up/email`, {
    body: JSON.stringify({ email, name: "Owner", password: "passwordpassword" }),
    headers: { "content-type": "application/json", "origin": from },
    method: "POST",
  }))
}

it("refuses a sign-up from a foreign Origin while TEST is set", async () => {
  const auth = definition()

  const foreign = await signUp(auth, "https://evil.example")

  expect(foreign.status).toBe(403)
  expect(await foreign.json()).toMatchObject({ code: "INVALID_ORIGIN" })
  expect((await signUp(auth, origin)).status).toBe(200)
})

it("refuses a request with the session cookie from a foreign Origin while TEST is set", async () => {
  const auth = definition()
  const created = await signUp(auth, origin)
  const cookie = created.headers.getSetCookie().map(value => value.split(";")[0]).join("; ")

  const foreign = await handleAuthRequest(auth, new Request(`${origin}/api/auth/update-user`, {
    body: JSON.stringify({ name: "Evil" }),
    headers: { "content-type": "application/json", cookie, "origin": "https://evil.example" },
    method: "POST",
  }))

  expect(foreign.status).toBe(403)
})

it("keeps the Origin check off when the Auth Definition turns it off", async () => {
  const auth = definition({ advanced: { disableOriginCheck: true } })

  expect((await signUp(auth, "https://evil.example")).status).toBe(200)
})

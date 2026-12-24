import { memoryAdapter } from "better-auth/adapters/memory"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

import { handleAuthRequest, resetAuth } from "../src/internal/server.ts"
import { defineFixedAuth } from "./fixed-auth.ts"
import { authRequest, cookieHeader, memoryTables, signUpRequest } from "./support/http.ts"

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
  return defineFixedAuth({ appName: "ViteHub", emailAndPassword: { enabled: true }, database: memoryAdapter(memoryTables()), secret, ...options })
}

function signUp(auth: ReturnType<typeof definition>, from: string, email = "owner@example.com") {
  return handleAuthRequest(auth, signUpRequest(origin, { email, name: "Owner" }, { origin: from }))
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
  const cookie = cookieHeader(created)

  const foreign = await handleAuthRequest(auth, authRequest(origin, "update-user", { name: "Evil" }, { cookie, origin: "https://evil.example" }))

  expect(foreign.status).toBe(403)
})

it("keeps the Origin check off when the Auth Definition turns it off", async () => {
  const auth = definition({ advanced: { disableOriginCheck: true } })

  expect((await signUp(auth, "https://evil.example")).status).toBe(200)
})

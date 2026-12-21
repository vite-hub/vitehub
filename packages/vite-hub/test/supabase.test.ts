import { H3, H3Event } from "nitro/h3"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { requireSupabaseUser, useSupabase } from "../src/supabase.ts"

function request(cookie = "") {
  return new H3Event(new Request("https://app.example.test", { headers: { cookie } }))
}

beforeEach(() => {
  vi.stubEnv("SUPABASE_URL", "https://project.supabase.co")
  vi.stubEnv("SUPABASE_PUBLISHABLE_KEY", "sb_publishable_test")
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

it("shares the native client only within one request", () => {
  const event = request()
  const client = useSupabase(event)
  expect(useSupabase(event)).toBe(client)
  expect(useSupabase(request())).not.toBe(client)
  expect(event.res.headers.get("cache-control")).toContain("no-store")
})

it("rejects privileged keys before opening a session", () => {
  vi.stubEnv("SUPABASE_PUBLISHABLE_KEY", "sb_secret_test")
  expect(() => useSupabase(request())).toThrow(/publishable key/)
})

function encoded(value: unknown) {
  return Buffer.from(JSON.stringify(value)).toString("base64url")
}

function session(sub: string, aal = "aal1", anonymous = false) {
  const exp = Math.floor(Date.now() / 1000) + 3600
  return {
    access_token: `${encoded({ alg: "HS256" })}.${encoded({ sub, aal, exp, is_anonymous: anonymous })}.dGVzdA`,
    refresh_token: "refresh",
    expires_at: exp,
    user: { id: sub, factors: [] },
  }
}

function cookie(value: ReturnType<typeof session>) {
  return `sb-project-auth-token=base64-${encoded(value)}`
}

it("rejects a missing session and a token that Supabase refuses, even with an aal2 claim", async () => {
  await expect(requireSupabaseUser(request())).rejects.toMatchObject({ status: 401 })
  vi.stubGlobal("fetch", async () => Response.json({ message: "Invalid token" }, { status: 401 }))
  await expect(requireSupabaseUser(request(cookie(session("a", "aal2"))))).rejects.toMatchObject({ status: 401 })
})

it("rejects anonymous accounts and distinguishes a provider outage from an invalid session", async () => {
  vi.stubGlobal("fetch", async () => Response.json({ id: "a" }))
  await expect(requireSupabaseUser(request(cookie(session("a", "aal1", true))))).rejects.toMatchObject({ status: 401 })
  vi.stubGlobal("fetch", async () => Response.json({ message: "Too many requests" }, { status: 429 }))
  await expect(requireSupabaseUser(request(cookie(session("a"))))).rejects.toMatchObject({ status: 503 })
})

it("clears a session created earlier in the same request", async () => {
  const event = request()
  const { auth } = useSupabase(event)
  vi.stubGlobal("fetch", async () => Response.json({ ...session("a"), expires_in: 3600 }))
  expect((await auth.signInWithPassword({ email: "a@example.test", password: "example" })).error).toBeNull()
  expect((await auth.signOut()).error).toBeNull()
  const cookies = event.res.headers.getSetCookie().filter(value => value.startsWith("sb-project-auth-token="))
  expect(cookies.at(-1)).toContain("Max-Age=0")
})

it("uses the verified account for enrollment even if the cookie lists no factors", async () => {
  const event = request(cookie(session("a")))
  vi.stubGlobal("fetch", async () => Response.json({ id: "a", factors: [{ status: "verified" }] }))
  await expect(requireSupabaseUser(event, { mfa: "enrolled" })).rejects.toMatchObject({
    status: 403, data: { code: "SUPABASE_MFA_REQUIRED", action: "challenge" },
  })
})

it("allows users without a verified factor only when enrollment is optional", async () => {
  vi.stubGlobal("fetch", async () => Response.json({ id: "a", factors: [{ status: "unverified" }] }))
  const event = request(cookie(session("a")))
  await expect(requireSupabaseUser(event, { mfa: "enrolled" })).resolves.toMatchObject({ claims: { sub: "a" } })
  await expect(requireSupabaseUser(event, { mfa: "required" })).rejects.toMatchObject({ status: 403, data: { action: "enroll" } })
})

it("sends each verified caller's token to PostgREST", async () => {
  const users = ["a", "b"].map(id => session(id, "aal2"))
  vi.stubGlobal("fetch", async (input: string, init: RequestInit) => {
    const authorization = new Headers(init.headers).get("authorization")
    const id = users.find(user => authorization === `Bearer ${user.access_token}`)?.user.id
    return Response.json(input.endsWith("/auth/v1/user") ? { id } : [{ owner: id }])
  })
  const results = await Promise.all(users.map(async (user) => {
    const { supabase } = await requireSupabaseUser(request(cookie(user)), { mfa: "required" })
    return (await supabase.from("notes").select("owner")).data
  }))
  expect(results).toEqual([[{ owner: "a" }], [{ owner: "b" }]])
})

it("returns all refreshed cookie chunks and cache headers on an MFA refusal", async () => {
  const refreshed = { ...session("a"), expires_in: 3600, user: { id: "a", name: "x".repeat(4000) } }
  vi.stubGlobal("fetch", async (url: string) => Response.json(url.includes("/token?") ? refreshed : { id: "a" }))
  const app = new H3().get("/", async (event) => {
    await requireSupabaseUser(event, { mfa: "required" })
    return "private"
  })
  const expired = cookie({ ...session("a"), expires_at: 1 })
  const response = await app.fetch(new Request("https://app.example.test/", { headers: { cookie: expired } }))
  expect(response.status).toBe(403)
  expect(response.headers.get("cache-control")).toContain("no-store")
  expect(response.headers.get("pragma")).toBe("no-cache")
  expect(response.headers.getSetCookie().map(value => value.split("=")[0])).toEqual([
    "sb-project-auth-token", "sb-project-auth-token.0", "sb-project-auth-token.1",
  ])
})

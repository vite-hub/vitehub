import { afterEach, describe, expect, it, vi } from "vitest"

import { readAdminClaim } from "../src/admin-claim.ts"
import { readAdmins } from "../src/admins.ts"
import { readMembers } from "../src/members.ts"
import { resolveAuthOptions } from "../src/runtime-options.ts"
import { defineFixedAuth } from "./fixed-auth.ts"
import { requestEvent } from "./request-event.ts"

describe("Auth access variables", () => {
  afterEach(() => vi.unstubAllEnvs())

  const request = new Request("https://app.example.com/api/auth")
  const claim = `sha256:${"a".repeat(64)}`

  it("keeps the first occurrence of each admin and preserves account id case", () => {
    vi.stubEnv("VITEHUB_ADMINS", " GitHub:42, Ada@Example.com, oidc:Ab, github:42, , OIDC:ab, ada@example.com, oidc:Ab ")
    expect(readAdmins()).toEqual([
      { providerId: "github", accountId: "42" },
      { email: "ada@example.com" },
      { providerId: "oidc", accountId: "Ab" },
      { providerId: "oidc", accountId: "ab" },
    ])
  })

  it("validates entries after a long list of repeated admins", () => {
    const accounts = Array.from({ length: 500 }, (_, id) => `github:${id}`).join(",")
    vi.stubEnv("VITEHUB_ADMINS", `${accounts},${accounts}`)
    expect(readAdmins()).toHaveLength(500)
    vi.stubEnv("VITEHUB_ADMINS", `${accounts},${accounts},github:login`)
    expect(() => readAdmins()).toThrow(/numeric account id/)
  })

  it("reads only the requested bindings, including values that mask process variables", () => {
    vi.stubEnv("VITEHUB_ADMINS", "github:1")
    vi.stubEnv("VITEHUB_MEMBERS", "@example.com")
    vi.stubEnv("VITEHUB_ADMIN_CLAIM", claim)
    const unrelated = vi.fn()
    const event = requestEvent(request, Object.defineProperty({
      VITEHUB_ADMINS: undefined,
      VITEHUB_MEMBERS: {},
      VITEHUB_ADMIN_CLAIM: "",
    }, "OTHER", { enumerable: true, get: unrelated }))
    expect(readAdmins(event)).toEqual([])
    expect(readMembers(event)).toEqual([])
    expect(readAdminClaim(event)).toBeUndefined()
    expect(unrelated).not.toHaveBeenCalled()
  })

  it("ignores inherited and hidden bindings and reads the current process value", () => {
    const bindings = Object.defineProperty({ __proto__: { VITEHUB_ADMINS: "github:2" } }, "VITEHUB_ADMIN_CLAIM", { value: "invalid" })
    const event = requestEvent(request, bindings)
    vi.stubEnv("VITEHUB_ADMINS", "github:1")
    vi.stubEnv("VITEHUB_ADMIN_CLAIM", claim)
    expect(readAdmins(event)).toEqual([{ providerId: "github", accountId: "1" }])
    expect(readAdminClaim(event)).toBe(claim)
    vi.stubEnv("VITEHUB_ADMINS", "github:3")
    expect(readAdmins(event)).toEqual([{ providerId: "github", accountId: "3" }])
  })

  it("keys providers by the current access settings of each request", () => {
    const definition = defineFixedAuth({ secret: "test-secret" })
    const bindings = { VITEHUB_ADMINS: "github:1", VITEHUB_MEMBERS: "@example.com", VITEHUB_ADMIN_CLAIM: claim }
    const first = requestEvent(request, bindings)
    const second = requestEvent(request.clone(), { ...bindings })
    const key = (event: typeof first) => resolveAuthOptions(definition, { event, request: event["~standard"].req }).providerKey
    const initial = key(first)
    expect(initial).toBeDefined()
    for (const name of ["VITEHUB_ADMINS", "VITEHUB_MEMBERS", "VITEHUB_ADMIN_CLAIM"] as const) {
      const previous = bindings[name]
      bindings[name] = ""
      expect(key(first)).not.toBe(initial)
      expect(key(second)).toBe(initial)
      bindings[name] = previous
    }
  })
})

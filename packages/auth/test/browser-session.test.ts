import { describe, expect, it } from "vitest"

import { browserSession } from "../src/browser-session.ts"

describe("browserSession", () => {
  it("removes the session token and keeps the rest", () => {
    const found = { session: { id: "s1", token: "secret", userId: "u1" }, user: { id: "u1", name: "Ada" } }

    expect(browserSession(found)).toEqual({ session: { id: "s1", userId: "u1" }, user: { id: "u1", name: "Ada" } })
    expect(found.session.token).toBe("secret")
  })

  it("keeps a signed-out visitor signed out", () => {
    expect(browserSession(null)).toBeNull()
  })
})

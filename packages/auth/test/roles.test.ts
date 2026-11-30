import { describe, expect, it } from "vitest"

import { hasRole } from "../src/index.ts"

describe("hasRole()", () => {
  it("reads the comma-separated roles of the admin() plugin", () => {
    expect(hasRole({ role: "team, admin" }, "admin")).toBe(true)
    expect(hasRole({ role: "team,admin" }, ["owner", "team"])).toBe(true)
    expect(hasRole({ role: "user" }, ["team", "admin"])).toBe(false)
    expect(hasRole({ role: "teammate" }, "team")).toBe(false)
    expect(hasRole({}, "team")).toBe(false)
    expect(hasRole(null, "team")).toBe(false)
  })
})

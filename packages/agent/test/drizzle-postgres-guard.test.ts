import { describe, expect, it } from "vitest"

import { assertAgentInvocationsPostgresDriver } from "../src/vite.ts"

describe("Agent Invocations on Drizzle's own Postgres driver", () => {
  it("fails the build with a coded error, and accepts the drivers that the journal supports", () => {
    expect(() => assertAgentInvocationsPostgresDriver("default", "drizzle-postgres")).toThrow(expect.objectContaining({ code: "AGENT_INVOCATIONS_POSTGRES_DRIVER_UNSUPPORTED" }))
    for (const driver of [undefined, "node-postgres", "pglite"]) expect(() => assertAgentInvocationsPostgresDriver("default", driver)).not.toThrow()
  })
})

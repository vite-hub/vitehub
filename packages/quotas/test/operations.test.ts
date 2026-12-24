import { expect, it } from "vitest"

import { quotasOperations } from "../src/operations.ts"

function format(name: string, output: unknown): string {
  const found = quotasOperations.find(candidate => candidate.name === name)
  if (!found?.cli?.format) throw new TypeError(`Missing the CLI format of ${name}`)
  // SAFETY: the test gives each formatter the output shape that its operation returns, or that shape after JSON.
  return found.cli.format(output as never)
}

it("prints the reset time of a meter that RPC sent as a JSON string, a Date, or null", () => {
  const meter = { used: 2, limit: 5, remaining: 3 }
  const text = format("quotas.read", JSON.parse(JSON.stringify({
    plan: "free",
    meters: { publishes: { ...meter, resetAt: new Date("2026-12-24T00:00:00Z") }, seats: { ...meter, resetAt: null } },
  })))
  expect(text).toContain("2026-12-24T00:00:00.000Z")
  expect(text).toMatch(/seats\s+2\s+5\s+3\s+-/)
  expect(format("quotas.read", { plan: "free", meters: { publishes: { ...meter, resetAt: new Date("2026-12-24T00:00:00Z") } } })).toContain("2026-12-24T00:00:00.000Z")
})

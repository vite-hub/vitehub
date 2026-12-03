import fc from "fast-check"
import { describe, expect, it } from "vitest"

import { propertyRuns } from "../../internal/test-utils/property.ts"
import { agentDiagnostics } from "../src/agent-diagnostics.ts"

type Create = (options: { message: string }) => { docs?: string, fix?: string, message: string }

const catalog = agentDiagnostics as unknown as Record<string, Create>

function codesBetween(first: number, last: number): string[] {
  return Object.keys(catalog).filter((code) => {
    const number = /^AGENT_R(\d{4})$/.exec(code)?.[1]
    return number !== undefined && Number(number) >= first && Number(number) <= last
  })
}

describe("Agent diagnostics properties", () => {
  it("gives each code from AGENT_R0638 to AGENT_R0770 a fix and its docs page, whatever the message (#4496)", () => {
    const codes = codesBetween(638, 770)
    expect(codes.length).toBeGreaterThan(50)
    fc.assert(fc.property(fc.constantFrom(...codes), fc.string({ unit: "binary" }), (code, message) => {
      const error = catalog[code]!({ message })
      expect(error.fix, code).toMatch(/\S/)
      expect(error.docs, code).toBe(`https://vitehub.dev/docs/agents/diagnostics/${code.toLowerCase()}`)
    }), propertyRuns())
  })

  it("gives the codes that relay a provider or steer error a fix and keeps their message (#4536)", () => {
    const relayed = ["AGENT_R0784", "AGENT_R0785", "AGENT_R0786", "AGENT_R0789", "AGENT_R0800", "AGENT_R0856", "AGENT_R0857"]
    fc.assert(fc.property(fc.constantFrom(...relayed), fc.string({ unit: "binary" }), (code, message) => {
      const error = catalog[code]!({ message })
      expect(error.message, code).toBe(message)
      expect(error.fix, code).toMatch(/\S/)
    }), propertyRuns())
  })
})

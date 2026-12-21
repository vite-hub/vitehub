import fc from "fast-check"
import { describe, expect, it } from "vitest"

import { hostileKey, propertyRuns } from "../../internal/test-utils/property.ts"
import { createConnectionsCliContributor } from "../src/cli.ts"
import { createCliHarness } from "./support/http.ts"

const known = createConnectionsCliContributor().namespaces[0]!.features.map(feature => feature.name)
const objectNames = Object.getOwnPropertyNames(Object.prototype)
const unknown = fc.oneof(fc.constantFrom(...objectNames), hostileKey).filter(name => !known.includes(name))
const flags = fc.constantFrom<string[]>([], ["--help"], ["--json"])

async function run(command: string, args: string[]) {
  const cli = createCliHarness({ url: "" })
  const code = await cli.run(command, args)
  return { ...cli.output, code }
}

describe("vitehub connections commands (#6909)", () => {
  it("shows usage and returns 1 for unknown commands", async () => {
    await fc.assert(fc.asyncProperty(unknown, flags, async (command, args) => {
      const result = await run(command, args)
      expect(result.code).toBe(1)
      expect(result.stdout).toMatch(/^Usage: vitehub connections /)
      expect(result.stderr).toBe("")
    }), propertyRuns())
  })

  it.each(known)("shows help for %s", async command => {
    const result = await run(command, ["--help"])
    expect(result.code).toBe(0)
    expect(result.stdout).toMatch(/^Usage: vitehub connections /)
    expect(result.stderr).toBe("")
  })
})

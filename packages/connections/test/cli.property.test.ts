import fc from "fast-check"
import { describe, expect, it } from "vitest"

import { hostileKey, propertyRuns } from "../../internal/test-utils/property.ts"
import { createConnectionsCliContributor, runConnectionsCli } from "../src/cli.ts"

const known = createConnectionsCliContributor().namespaces[0]!.features.map(feature => feature.name)
const objectNames = Object.getOwnPropertyNames(Object.prototype)
const unknown = fc.oneof(fc.constantFrom(...objectNames), hostileKey).filter(name => !known.includes(name))
const flags = fc.constantFrom<string[]>([], ["--help"], ["--json"])

async function run(command: string, args: string[]) {
  const output = { stderr: "", stdout: "" }
  const code = await runConnectionsCli(command, args, {
    env: {},
    stderr: { write: (chunk: string | Uint8Array) => (output.stderr += String(chunk)) },
    stdout: { write: (chunk: string | Uint8Array) => (output.stdout += String(chunk)) },
  })
  return { ...output, code }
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

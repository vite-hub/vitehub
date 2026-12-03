import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

import fc from "fast-check"
import { describe, expect, it } from "vitest"

import { propertyRuns } from "../../internal/test-utils/property.ts"
import { discoverAgentGatewayEnv } from "../src/channel-env-discovery.ts"

const presets = ["anthropic", "openai", "openrouter", "vercel", "litellm", "ollama"] as const

const placement = fc.constantFrom(
  { path: "server/utils/gateway.ts", scanned: true },
  { path: "server/channels/ask/duplicates.ts", scanned: true },
  { path: "server/routes/api/ask.ts", scanned: true },
  { path: "channels/ask.channel.ts", scanned: true },
  { path: "server/utils/gateway.test.ts", scanned: false },
)

const file = fc.record({
  place: placement,
  preset: fc.constantFrom(...presets),
  imported: fc.boolean(),
})

describe("discoverAgentGatewayEnv() properties", () => {
  it("declares each preset that a server or Channel file imports from vite-hub/gateways, and no other (#4889)", async () => {
    await fc.assert(fc.asyncProperty(fc.array(file, { maxLength: 4 }), async (files) => {
      const root = await mkdtemp(join(tmpdir(), "vitehub-gateway-env-property-"))
      try {
        const written = new Set<string>()
        const expected = new Set<string>()
        for (const { place, preset, imported } of files) {
          if (written.has(place.path)) continue
          written.add(place.path)
          const target = join(root, place.path)
          await mkdir(dirname(target), { recursive: true })
          const source = imported
            ? `import { ${preset} } from "vite-hub/gateways"\nexport const gateway = ${preset}()\n`
            : `const ${preset} = () => ({})\nexport const gateway = ${preset}()\n`
          await writeFile(target, source)
          if (imported && place.scanned) expected.add(preset)
        }
        expect(Object.keys(discoverAgentGatewayEnv({ rootDir: root })).sort()).toEqual([...expected].sort())
      }
      finally {
        await rm(root, { force: true, recursive: true })
      }
    }), propertyRuns())
  })
})

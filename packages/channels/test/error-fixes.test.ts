import { expect, it } from "vitest"

import { channelsErrorDiagnostics } from "../src/error-diagnostics.ts"
import { webhook } from "../src/adapters.ts"
import { defineChannel } from "../src/index.ts"
import { discoverInboundChannels } from "../src/vite.ts"
import { tempDir, writeChannel } from "./support/fs.ts"

const fixedCodes = [
  "CHANNELS_C0001",
  "CHANNELS_C0007",
  "CHANNELS_C0008",
  "CHANNELS_C0009",
  "CHANNELS_C0011",
] as const

it("gives each Channels build and definition code a fix and its own docs page", () => {
  for (const code of fixedCodes) {
    const error = channelsErrorDiagnostics[code]({ message: "m" })
    expect(error.fix, code).toMatch(/\S/)
    expect(error.docs, code).toBe(`https://vitehub.dev/docs/channels/diagnostics/${code.toLowerCase()}`)
  }
})

it("names the adapter when defineChannel() has none", () => {
  expect(() => defineChannel({} as never)).toThrow(expect.objectContaining({
    code: "CHANNELS_C0007",
    fix: expect.stringContaining("defineChannel({ adapter })"),
  }))
})

it("names signature and secret when a webhook adapter cannot verify requests", () => {
  expect(() => defineChannel({ adapter: webhook({ secret: "s" } as never) })).toThrow(expect.objectContaining({
    code: "CHANNELS_C0011",
    fix: expect.stringContaining("`secret: false`"),
  }))
})

it("names the literal rule when a webhook path is not a literal", async () => {
  const root = await tempDir()
  await writeChannel(root, "server/channels/payments.ts", "import { defineChannel } from 'vite-hub/channels'\nimport { stripe } from 'vite-hub/channels/adapters'\nexport default defineChannel({ adapter: stripe({ path: process.env.STRIPE_PATH }) })")
  expect(() => discoverInboundChannels(root)).toThrow(expect.objectContaining({
    code: "CHANNELS_ROUTE_UNREADABLE",
    fix: expect.stringContaining("string literals"),
  }))
})

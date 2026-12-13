import { runWithActiveCloudflareEnv } from "@vite-hub/internal/runtime/cloudflare-env"
import fc from "fast-check"
import { expect, it } from "vitest"

import { propertyRuns } from "../../internal/test-utils/property.ts"
import { kvWriteOptions } from "../src/errors.ts"
import { disposeKVStores, kv } from "../src/runtime/storage.ts"
import { requireTtlMilliseconds } from "../src/runtime/ttl.ts"

it("preserves whole milliseconds through the driver write options", () => {
  fc.assert(fc.property(fc.integer({ min: 1, max: 86_400_000 }), (ms) => {
    const { ttl } = kvWriteOptions("set", { ttl: `${ms}ms` })
    expect(requireTtlMilliseconds(ttl)).toBe(ms)
  }), propertyRuns())
})

it("sends the first whole Cloudflare second at or after the requested TTL for single and batch writes", async () => {
  const expirations: number[] = []
  const KV = {
    delete: async () => undefined,
    get: async () => null,
    async put(_key: string, _value: string, options: { expirationTtl: number }) {
      expirations.push(options.expirationTtl)
    },
  }
  try {
    await runWithActiveCloudflareEnv({ KV }, async () => {
      await fc.assert(fc.asyncProperty(fc.integer({ min: 1, max: 120_000 }), async (ms) => {
        expirations.length = 0
        const options = { ttl: `${ms}ms` } as const
        expect((await kv.set("single", "value", options))[0]).toBeUndefined()
        expect((await kv.setMany([{ key: "batch", value: "value" }], options))[0]).toBeUndefined()
        const seconds = Math.max(60, Math.ceil(ms / 1000))
        expect(expirations).toEqual([seconds, seconds])
      }), propertyRuns())
    })
  }
  finally {
    await disposeKVStores()
  }
})

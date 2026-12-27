import { createOperationRegistry } from "@vite-hub/internal/operations"
import { describe, expect, it } from "vitest"

import { compressOperations, createCompressOperations } from "../src/operations.ts"
import { compressHosts, resolveCompressPlan } from "../src/plan.ts"

import type { CompressOption } from "../src/types.ts"

const modes = ["auto", "always", "off"] as const

function call(operations: typeof compressOperations, input: unknown) {
  const registry = createOperationRegistry([{ operations }])
  return registry.call("compress.plan", input, { app: { access: { mode: "app", sections: "all" }, user: null }, caller: "http" })
}

describe("compress.plan operation", () => {
  it("declares a read operation", () => {
    expect(compressOperations).toHaveLength(1)
    const [plan] = compressOperations
    expect(plan).toMatchObject({ kind: "read", name: "compress.plan", user: false })
    expect(plan?.description).toBe("Show the resolved compression and ETag plan for a host.")
  })

  for (const mode of modes) {
    for (const host of compressHosts) {
      for (const dev of [false, true]) {
        it(`matches resolveCompressPlan for ${host}, mode ${mode}, dev ${dev}`, async () => {
          const options: CompressOption = { mode }
          const result = await call(createCompressOperations(options), { dev, host })
          if (host === "aws-lambda" && mode === "always") {
            expect(result).toMatchObject({ ok: false })
            return
          }
          expect(result).toEqual(expect.objectContaining({ ok: true, output: resolveCompressPlan(options, host, { dev }) }))
        })
      }
    }
  }

  it("keeps gzip only for Cloudflare in always mode", async () => {
    const result = await call(createCompressOperations({ mode: "always" }), { host: "cloudflare" })
    expect(result).toMatchObject({ ok: true, output: { compressor: "server", encodings: ["gzip"] } })
  })

  it("reports static precompression on Node", async () => {
    const result = await call(createCompressOperations({ static: true }), { host: "node" })
    expect(result).toMatchObject({ ok: true, output: { compressor: "server", staticPrecompress: { brotli: true, gzip: true, zstd: true } } })
  })

  it("falls back to the host that the plugin resolved", async () => {
    const result = await call(createCompressOperations(true, "vercel"), {})
    expect(result).toMatchObject({ ok: true, output: { compressor: "host", dev: false } })
  })

  it("returns null when compression is off", async () => {
    expect(await call(createCompressOperations(false), { host: "node" })).toEqual(expect.objectContaining({ ok: true, output: null }))
  })

  it("rejects an unknown host", async () => {
    expect(await call(compressOperations, { host: "bun" })).toMatchObject({ ok: false })
  })
})

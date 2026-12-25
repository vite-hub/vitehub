import { describe, expect, it } from "vitest"

import { compressErrors } from "../src/errors.ts"
import { compressHosts, resolveCompressPlan, type CompressHost } from "../src/plan.ts"

import type { CompressMode, Encoding } from "../src/types.ts"

const BR_GZIP_HOSTS: readonly CompressHost[] = ["vercel", "netlify", "deno"]
const STATIC_ALL = { gzip: true, brotli: true, zstd: true } as const

interface MatrixRow {
  host: CompressHost
  mode: CompressMode
  dev: boolean
  compressor: "server" | "host" | "off"
  encodings: Encoding[]
  staticPrecompress: typeof STATIC_ALL | false
}

const MATRIX: readonly MatrixRow[] = [
  { host: "aws-lambda", mode: "auto", dev: false, compressor: "off", encodings: [], staticPrecompress: false },
  { host: "node", mode: "auto", dev: false, compressor: "server", encodings: ["zstd", "br", "gzip"], staticPrecompress: false },
  { host: "cloudflare", mode: "auto", dev: false, compressor: "host", encodings: [], staticPrecompress: false },
  { host: "vercel", mode: "auto", dev: false, compressor: "host", encodings: [], staticPrecompress: false },
  { host: "netlify", mode: "auto", dev: false, compressor: "host", encodings: [], staticPrecompress: false },
  { host: "deno", mode: "auto", dev: false, compressor: "host", encodings: [], staticPrecompress: false },

  { host: "node", mode: "always", dev: false, compressor: "server", encodings: ["zstd", "br", "gzip"], staticPrecompress: false },
  { host: "cloudflare", mode: "always", dev: false, compressor: "server", encodings: ["gzip"], staticPrecompress: false },
  { host: "vercel", mode: "always", dev: false, compressor: "server", encodings: ["br", "gzip"], staticPrecompress: false },
  { host: "netlify", mode: "always", dev: false, compressor: "server", encodings: ["br", "gzip"], staticPrecompress: false },
  { host: "deno", mode: "always", dev: false, compressor: "server", encodings: ["gzip"], staticPrecompress: false },

  { host: "aws-lambda", mode: "off", dev: false, compressor: "off", encodings: [], staticPrecompress: false },
  { host: "node", mode: "off", dev: false, compressor: "off", encodings: [], staticPrecompress: false },
  { host: "cloudflare", mode: "off", dev: false, compressor: "off", encodings: [], staticPrecompress: false },
  { host: "vercel", mode: "off", dev: false, compressor: "off", encodings: [], staticPrecompress: false },
  { host: "netlify", mode: "off", dev: false, compressor: "off", encodings: [], staticPrecompress: false },
  { host: "deno", mode: "off", dev: false, compressor: "off", encodings: [], staticPrecompress: false },

  { host: "aws-lambda", mode: "auto", dev: true, compressor: "off", encodings: [], staticPrecompress: false },
  { host: "node", mode: "auto", dev: true, compressor: "off", encodings: [], staticPrecompress: false },
  { host: "cloudflare", mode: "auto", dev: true, compressor: "off", encodings: [], staticPrecompress: false },
  { host: "vercel", mode: "auto", dev: true, compressor: "off", encodings: [], staticPrecompress: false },
  { host: "netlify", mode: "auto", dev: true, compressor: "off", encodings: [], staticPrecompress: false },
  { host: "deno", mode: "auto", dev: true, compressor: "off", encodings: [], staticPrecompress: false },

  { host: "node", mode: "always", dev: true, compressor: "server", encodings: ["zstd", "br", "gzip"], staticPrecompress: false },
  { host: "cloudflare", mode: "always", dev: true, compressor: "server", encodings: ["gzip"], staticPrecompress: false },
  { host: "vercel", mode: "always", dev: true, compressor: "server", encodings: ["br", "gzip"], staticPrecompress: false },
  { host: "netlify", mode: "always", dev: true, compressor: "server", encodings: ["br", "gzip"], staticPrecompress: false },
  { host: "deno", mode: "always", dev: true, compressor: "server", encodings: ["gzip"], staticPrecompress: false },

  { host: "aws-lambda", mode: "off", dev: true, compressor: "off", encodings: [], staticPrecompress: false },
  { host: "node", mode: "off", dev: true, compressor: "off", encodings: [], staticPrecompress: false },
  { host: "cloudflare", mode: "off", dev: true, compressor: "off", encodings: [], staticPrecompress: false },
  { host: "vercel", mode: "off", dev: true, compressor: "off", encodings: [], staticPrecompress: false },
  { host: "netlify", mode: "off", dev: true, compressor: "off", encodings: [], staticPrecompress: false },
  { host: "deno", mode: "off", dev: true, compressor: "off", encodings: [], staticPrecompress: false },
]

describe("resolveCompressPlan", () => {
  it("covers all host x mode x environment cells", () => {
    for (const dev of [true, false]) {
      expect(() => resolveCompressPlan({ mode: "always" }, "aws-lambda", { dev })).toThrow(expect.objectContaining({ code: "COMPRESS_ENCODINGS_UNSUPPORTED" }))
    }
    expect(MATRIX).toHaveLength(compressHosts.length * 3 * 2 - 2)
    for (const cell of MATRIX) {
      const plan = resolveCompressPlan({ mode: cell.mode }, cell.host, { dev: cell.dev })
      expect(plan).toEqual({
        compressor: cell.compressor,
        dev: cell.dev,
        encodings: cell.encodings,
        etag: true,
        exclude: [],
        mode: cell.mode,
        staticPrecompress: cell.staticPrecompress,
        threshold: 1024,
      })
    }
  })

  it("returns undefined when disabled", () => {
    for (const host of compressHosts) {
      expect(resolveCompressPlan(false, host)).toBeUndefined()
      expect(resolveCompressPlan(undefined, host)).toBeUndefined()
    }
  })

  it("honors static: false on Node for auto and always modes", () => {
    for (const mode of ["auto", "always"] as const) {
      expect(resolveCompressPlan({ mode, static: false }, "node")?.staticPrecompress).toBe(false)
      expect(resolveCompressPlan({ mode, static: true }, "node")?.staticPrecompress).toEqual(STATIC_ALL)
    }
  })

  it("rejects Brotli as the only origin encoding on Deno", () => {
    expect(() => resolveCompressPlan({ mode: "always", encodings: ["br"] }, "deno")).toThrow()
  })

  it("preserves custom encodings, etag, exclude, and threshold while capping per-host encodings", () => {
    expect(resolveCompressPlan({
      encodings: ["gzip", "zstd", "br"],
      etag: false,
      exclude: ["/api/stream"],
      mode: "always",
      threshold: 2048,
    }, "cloudflare")).toEqual({
      compressor: "server",
      dev: false,
      encodings: ["gzip"],
      etag: false,
      exclude: ["/api/stream"],
      mode: "always",
      staticPrecompress: false,
      threshold: 2048,
    })

    expect(resolveCompressPlan({
      encodings: ["gzip", "zstd", "br"],
      etag: false,
      exclude: ["/api/stream"],
      mode: "always",
      threshold: 2048,
    }, "vercel")).toEqual({
      compressor: "server",
      dev: false,
      encodings: ["gzip", "br"],
      etag: false,
      exclude: ["/api/stream"],
      mode: "always",
      staticPrecompress: false,
      threshold: 2048,
    })

    expect(resolveCompressPlan({ encodings: ["zstd"], mode: "always" }, "node")?.encodings).toEqual(["zstd"])
  })

  it("throws COMPRESS_ENCODINGS_UNSUPPORTED when mode: always leaves no supported encodings on a managed host", () => {
    for (const encodings of [["br"], ["zstd"], ["zstd", "br"]] as Encoding[][]) {
      for (const dev of [false, true]) {
        let caught: unknown
        try {
          resolveCompressPlan({ encodings, mode: "always" }, "cloudflare", { dev })
        }
        catch (error) {
          caught = error
        }
        expect(compressErrors.COMPRESS_ENCODINGS_UNSUPPORTED.is(caught), `cloudflare ${encodings.join(",")} dev=${String(dev)}`).toBe(true)
        if (compressErrors.COMPRESS_ENCODINGS_UNSUPPORTED.is(caught)) {
          expect(caught.code).toBe("COMPRESS_ENCODINGS_UNSUPPORTED")
          expect(caught.why).toContain("cloudflare")
          expect(caught.why).toContain('"gzip"')
          expect(caught.fix).toContain('"gzip"')
          expect(caught.fix).not.toContain('"br"')
        }
      }
    }

    for (const host of BR_GZIP_HOSTS) {
      for (const dev of [false, true]) {
        let caught: unknown
        try {
          resolveCompressPlan({ encodings: ["zstd"], mode: "always" }, host, { dev })
        }
        catch (error) {
          caught = error
        }
        expect(compressErrors.COMPRESS_ENCODINGS_UNSUPPORTED.is(caught), `${host} dev=${String(dev)}`).toBe(true)
        if (compressErrors.COMPRESS_ENCODINGS_UNSUPPORTED.is(caught)) {
          expect(caught.code).toBe("COMPRESS_ENCODINGS_UNSUPPORTED")
          expect(caught.why).toContain(host)
          expect(caught.why).toContain('"br" and "gzip"')
          expect(caught.fix).toContain('"br"')
        }
      }
    }
  })

  it("rejects invalid hosts and invalid options", () => {
    expect(() => resolveCompressPlan(true, "aws" as CompressHost)).toThrow()
    try {
      resolveCompressPlan(true, "aws" as CompressHost)
    }
    catch (error) {
      expect(compressErrors.COMPRESS_OPTION_INVALID.is(error)).toBe(true)
    }
    expect(() => resolveCompressPlan({ encodings: [] }, "node")).toThrow()
  })
})

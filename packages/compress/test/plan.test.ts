import { describe, expect, it } from "vitest"

import { compressErrors } from "../src/errors.ts"
import { resolveCompressPolicy, resolveStaticPrecompress, type CompressHost } from "../src/plan.ts"

import type { CompressMode, Encoding } from "../src/types.ts"

const ALL_HOSTS: readonly CompressHost[] = ["node", "cloudflare", "vercel", "netlify", "deno"]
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
  { host: "node", mode: "auto", dev: false, compressor: "server", encodings: ["zstd", "br", "gzip"], staticPrecompress: STATIC_ALL },
  { host: "cloudflare", mode: "auto", dev: false, compressor: "host", encodings: [], staticPrecompress: false },
  { host: "vercel", mode: "auto", dev: false, compressor: "host", encodings: [], staticPrecompress: false },
  { host: "netlify", mode: "auto", dev: false, compressor: "host", encodings: [], staticPrecompress: false },
  { host: "deno", mode: "auto", dev: false, compressor: "host", encodings: [], staticPrecompress: false },

  { host: "node", mode: "always", dev: false, compressor: "server", encodings: ["zstd", "br", "gzip"], staticPrecompress: STATIC_ALL },
  { host: "cloudflare", mode: "always", dev: false, compressor: "server", encodings: ["br", "gzip"], staticPrecompress: false },
  { host: "vercel", mode: "always", dev: false, compressor: "server", encodings: ["br", "gzip"], staticPrecompress: false },
  { host: "netlify", mode: "always", dev: false, compressor: "server", encodings: ["br", "gzip"], staticPrecompress: false },
  { host: "deno", mode: "always", dev: false, compressor: "server", encodings: ["br", "gzip"], staticPrecompress: false },

  { host: "node", mode: "off", dev: false, compressor: "off", encodings: [], staticPrecompress: false },
  { host: "cloudflare", mode: "off", dev: false, compressor: "off", encodings: [], staticPrecompress: false },
  { host: "vercel", mode: "off", dev: false, compressor: "off", encodings: [], staticPrecompress: false },
  { host: "netlify", mode: "off", dev: false, compressor: "off", encodings: [], staticPrecompress: false },
  { host: "deno", mode: "off", dev: false, compressor: "off", encodings: [], staticPrecompress: false },

  { host: "node", mode: "auto", dev: true, compressor: "off", encodings: [], staticPrecompress: false },
  { host: "cloudflare", mode: "auto", dev: true, compressor: "off", encodings: [], staticPrecompress: false },
  { host: "vercel", mode: "auto", dev: true, compressor: "off", encodings: [], staticPrecompress: false },
  { host: "netlify", mode: "auto", dev: true, compressor: "off", encodings: [], staticPrecompress: false },
  { host: "deno", mode: "auto", dev: true, compressor: "off", encodings: [], staticPrecompress: false },

  { host: "node", mode: "always", dev: true, compressor: "server", encodings: ["zstd", "br", "gzip"], staticPrecompress: false },
  { host: "cloudflare", mode: "always", dev: true, compressor: "server", encodings: ["br", "gzip"], staticPrecompress: false },
  { host: "vercel", mode: "always", dev: true, compressor: "server", encodings: ["br", "gzip"], staticPrecompress: false },
  { host: "netlify", mode: "always", dev: true, compressor: "server", encodings: ["br", "gzip"], staticPrecompress: false },
  { host: "deno", mode: "always", dev: true, compressor: "server", encodings: ["br", "gzip"], staticPrecompress: false },

  { host: "node", mode: "off", dev: true, compressor: "off", encodings: [], staticPrecompress: false },
  { host: "cloudflare", mode: "off", dev: true, compressor: "off", encodings: [], staticPrecompress: false },
  { host: "vercel", mode: "off", dev: true, compressor: "off", encodings: [], staticPrecompress: false },
  { host: "netlify", mode: "off", dev: true, compressor: "off", encodings: [], staticPrecompress: false },
  { host: "deno", mode: "off", dev: true, compressor: "off", encodings: [], staticPrecompress: false },
]

describe("resolveCompressPolicy", () => {
  it("covers all 30 host x mode x environment cells", () => {
    expect(MATRIX).toHaveLength(30)
    for (const cell of MATRIX) {
      const plan = resolveCompressPolicy({ mode: cell.mode }, cell.host, { dev: cell.dev })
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
      expect(resolveStaticPrecompress({ mode: cell.mode }, cell.host, { dev: cell.dev })).toEqual(cell.staticPrecompress)
    }
  })

  it("returns undefined policy and false staticPrecompress when disabled", () => {
    for (const host of ALL_HOSTS) {
      expect(resolveCompressPolicy(false, host)).toBeUndefined()
      expect(resolveCompressPolicy(undefined, host)).toBeUndefined()
      expect(resolveStaticPrecompress(false, host)).toBe(false)
      expect(resolveStaticPrecompress(undefined, host)).toBe(false)
    }
  })

  it("honors static: false on Node for auto and always modes", () => {
    for (const mode of ["auto", "always"] as const) {
      expect(resolveCompressPolicy({ mode, static: false }, "node")?.staticPrecompress).toBe(false)
      expect(resolveStaticPrecompress({ mode, static: false }, "node")).toBe(false)
      expect(resolveStaticPrecompress({ mode, static: true }, "node")).toEqual(STATIC_ALL)
    }
  })

  it("preserves custom encodings, etag, exclude, and threshold while capping zstd on managed hosts", () => {
    expect(resolveCompressPolicy({
      encodings: ["gzip", "zstd", "br"],
      etag: false,
      exclude: ["/api/stream"],
      mode: "always",
      threshold: 2048,
    }, "cloudflare")).toEqual({
      compressor: "server",
      dev: false,
      encodings: ["gzip", "br"],
      etag: false,
      exclude: ["/api/stream"],
      mode: "always",
      staticPrecompress: false,
      threshold: 2048,
    })

    expect(resolveCompressPolicy({ encodings: ["zstd"], mode: "always" }, "vercel")?.encodings).toEqual([])
    expect(resolveCompressPolicy({ encodings: ["zstd"], mode: "always" }, "node")?.encodings).toEqual(["zstd"])
  })

  it("rejects invalid hosts and invalid options", () => {
    expect(() => resolveCompressPolicy(true, "aws" as CompressHost)).toThrow()
    try {
      resolveCompressPolicy(true, "aws" as CompressHost)
    }
    catch (error) {
      expect(compressErrors.COMPRESS_OPTION_INVALID.is(error)).toBe(true)
    }
    expect(() => resolveStaticPrecompress({ encodings: [] }, "node")).toThrow()
  })
})

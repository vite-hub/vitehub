/**
 * Contract: resolves validated compression options into a host- and environment-specific `ResolvedCompressPlan`
 * including static asset precompression config (`plan.staticPrecompress`).
 * Callers rely on exact host/mode/dev semantics across AWS Lambda, Node, Cloudflare, Vercel, Netlify, and Deno,
 * and on `COMPRESS_ENCODINGS_UNSUPPORTED` being thrown if `mode: "always"` leaves no supported encodings on a host.
 * This module is pure and does not touch files or Nitro config.
 */

import { compressErrors } from "./errors.ts"
import { normalizeCompressOptions } from "./options.ts"

import type { CompressMode, CompressOption, CompressPolicy, Encoding } from "./types.ts"

/** Deployment hosts supported by ViteHub compression policy resolution. */
export type CompressHost = (typeof compressHosts)[number]

/** Nitro `compressPublicAssets` configuration for precompressing static files on Node. */
export interface StaticPrecompressOptions {
  gzip: true
  brotli: true
  zstd: true
}

/** Resolved compression policy together with static precompression and context flags. */
export interface ResolvedCompressPlan extends CompressPolicy {
  mode: CompressMode
  dev: boolean
  staticPrecompress: StaticPrecompressOptions | false
}

/** Optional resolution context for `resolveCompressPlan`. */
export interface ResolveCompressPlanOptions {
  dev?: boolean
}

export const compressHosts = ["node", "cloudflare", "vercel", "netlify", "deno", "aws-lambda"] as const
const VALID_HOSTS: ReadonlySet<string> = new Set(compressHosts)

/** Asserts that `host` is a supported `CompressHost`, throwing `COMPRESS_OPTION_INVALID` otherwise. */
export function assertCompressHost(host: unknown): asserts host is CompressHost {
  if (typeof host !== "string" || !VALID_HOSTS.has(host)) {
    throw compressErrors.COMPRESS_OPTION_INVALID({
      expected: '"node", "cloudflare", "vercel", "netlify", "deno", or "aws-lambda"',
      option: "host",
      value: host,
    })
  }
}

function staticPrecompressFor(enabled: boolean): StaticPrecompressOptions | false {
  return enabled ? { gzip: true, brotli: true, zstd: true } : false
}

function resolveEncodingsForHost(encodings: readonly Encoding[], host: CompressHost): Encoding[] {
  if (host === "aws-lambda") return []
  if (host === "node") return [...encodings]
  if (host === "cloudflare" || host === "deno") return encodings.filter(encoding => encoding === "gzip")
  return encodings.filter(encoding => encoding !== "zstd")
}

/**
 * Resolves `CompressOption` for a target `host` and environment (`dev` vs built output).
 * Returns `undefined` when compression is disabled (`false` or `undefined`).
 */
export function resolveCompressPlan(
  options: CompressOption | undefined,
  host: CompressHost,
  opts: ResolveCompressPlanOptions = {},
): ResolvedCompressPlan | undefined {
  assertCompressHost(host)
  const normalized = normalizeCompressOptions(options)
  if (!normalized) return undefined

  const dev = opts.dev === true
  const plan = (
    compressor: CompressPolicy["compressor"],
    encodings: Encoding[],
    staticPrecompress: StaticPrecompressOptions | false = false,
  ): ResolvedCompressPlan => ({
    compressor,
    dev,
    encodings,
    etag: normalized.etag,
    exclude: [...normalized.exclude],
    mode: normalized.mode,
    staticPrecompress,
    threshold: normalized.threshold,
  })
  const nodeStatic = !dev && host === "node" ? staticPrecompressFor(normalized.static) : false

  if (normalized.mode === "off" || (normalized.mode === "auto" && (dev || host === "aws-lambda"))) return plan("off", [])
  if (normalized.mode === "auto") {
    return host === "node" ? plan("server", [...normalized.encodings], nodeStatic) : plan("host", [])
  }

  const encodings = resolveEncodingsForHost(normalized.encodings, host)
  if (encodings.length === 0) {
    throw compressErrors.COMPRESS_ENCODINGS_UNSUPPORTED({ encodings: normalized.encodings, host })
  }
  return plan("server", encodings, nodeStatic)
}

/**
 * Contract: resolves validated compression options into a host- and environment-specific `ResolvedCompressPlan`
 * and static asset precompression config. Callers rely on exact host/mode/dev semantics across Node, Cloudflare,
 * Vercel, Netlify, and Deno. This module is pure and does not touch files or Nitro config.
 */

import { compressErrors } from "./errors.ts"
import { normalizeCompressOptions } from "./options.ts"

import type { CompressMode, CompressOption, CompressPolicy, Encoding } from "./types.ts"

/** Deployment hosts supported by ViteHub compression policy resolution. */
export type CompressHost = "node" | "cloudflare" | "vercel" | "netlify" | "deno"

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

/** Optional resolution context for `resolveCompressPolicy` and `resolveStaticPrecompress`. */
export interface ResolveCompressPolicyOptions {
  dev?: boolean
}

const VALID_HOSTS: ReadonlySet<string> = new Set<CompressHost>(["node", "cloudflare", "vercel", "netlify", "deno"])

function assertCompressHost(host: unknown): asserts host is CompressHost {
  if (typeof host !== "string" || !VALID_HOSTS.has(host)) {
    throw compressErrors.COMPRESS_OPTION_INVALID({
      expected: '"node", "cloudflare", "vercel", "netlify", or "deno"',
      option: "host",
      value: host,
    })
  }
}

function staticPrecompressFor(enabled: boolean): StaticPrecompressOptions | false {
  return enabled ? { gzip: true, brotli: true, zstd: true } : false
}

function resolveEncodingsForHost(encodings: readonly Encoding[], host: CompressHost): Encoding[] {
  return host === "node" ? [...encodings] : encodings.filter(encoding => encoding !== "zstd")
}

/**
 * Resolves `CompressOption` for a target `host` and environment (`dev` vs built output).
 * Returns `undefined` when compression is disabled (`false` or `undefined`).
 */
export function resolveCompressPolicy(
  options: CompressOption | undefined,
  host: CompressHost,
  opts: ResolveCompressPolicyOptions = {},
): ResolvedCompressPlan | undefined {
  assertCompressHost(host)
  const normalized = normalizeCompressOptions(options)
  if (!normalized) return undefined

  const dev = opts.dev === true
  const base = {
    dev,
    etag: normalized.etag,
    exclude: [...normalized.exclude],
    mode: normalized.mode,
    threshold: normalized.threshold,
  }

  if (normalized.mode === "off") {
    return {
      ...base,
      compressor: "off",
      encodings: [],
      staticPrecompress: false,
    }
  }

  if (normalized.mode === "auto") {
    if (dev) {
      return {
        ...base,
        compressor: "off",
        encodings: [],
        staticPrecompress: false,
      }
    }
    if (host === "node") {
      return {
        ...base,
        compressor: "server",
        encodings: [...normalized.encodings],
        staticPrecompress: staticPrecompressFor(normalized.static),
      }
    }
    return {
      ...base,
      compressor: "host",
      encodings: [],
      staticPrecompress: false,
    }
  }

  return {
    ...base,
    compressor: "server",
    encodings: resolveEncodingsForHost(normalized.encodings, host),
    staticPrecompress: !dev && host === "node" ? staticPrecompressFor(normalized.static) : false,
  }
}

/**
 * Resolves Nitro's `compressPublicAssets` setting for static files on `host`.
 * Returns `{ gzip: true, brotli: true, zstd: true }` only on Node built output when `static` is enabled and `mode` is not `"off"`.
 */
export function resolveStaticPrecompress(
  options: CompressOption | undefined,
  host: CompressHost,
  opts: ResolveCompressPolicyOptions = {},
): StaticPrecompressOptions | false {
  return resolveCompressPolicy(options, host, opts)?.staticPrecompress ?? false
}

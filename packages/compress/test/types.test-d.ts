import { describe, expectTypeOf, it } from "vitest"

import type { Plugin } from "vite"

import type * as RootEntry from "../src/index.ts"
import { installCompress as installPublicNodeCompress } from "../src/nitro.node.ts"
import { installCompress as installPublicWebCompress } from "../src/nitro.ts"
import { installCompress as installNodeCompress } from "../src/runtime/install.node.ts"
import { installCompress as installWebCompress } from "../src/runtime/install.ts"
import type { CompressInstallOptions, InstallCompressOptions, NitroAppLike } from "../src/runtime/shared.ts"
import type {
  CompressMode,
  CompressOption,
  CompressOptions,
  CompressPolicy,
  Compressor,
  CompressorOptions,
  Encoding,
} from "../src/types.ts"
import {
  compressErrors,
  hubCompress,
  normalizeCompressOptions,
  resolveCompressPlan,
  type CompressErrorCode,
  type CompressHost,
  type HubCompressContext,
  type NormalizedCompressOptions,
  type ResolveCompressPlanOptions,
  type ResolvedCompressPlan,
  type StaticPrecompressOptions,
} from "../src/vite.ts"

describe("@vite-hub/compress types", () => {
  it("pins error codes and option/policy/compressor contracts", () => {
    expectTypeOf<CompressErrorCode>().toEqualTypeOf<"COMPRESS_ENCODINGS_UNSUPPORTED" | "COMPRESS_OPTION_INVALID" | "COMPRESS_URL_SCHEMA_ASYNC" | "COMPRESS_URL_STATE_UNSERIALIZABLE">()
    expectTypeOf(compressErrors.COMPRESS_OPTION_INVALID({ expected: "a boolean", option: "etag", value: 1 }).code).toEqualTypeOf<"COMPRESS_OPTION_INVALID">()
    expectTypeOf(compressErrors.COMPRESS_ENCODINGS_UNSUPPORTED({ encodings: ["zstd"], host: "cloudflare" }).code).toEqualTypeOf<"COMPRESS_ENCODINGS_UNSUPPORTED">()
    expectTypeOf(compressErrors.COMPRESS_URL_SCHEMA_ASYNC({ key: "f" }).code).toEqualTypeOf<"COMPRESS_URL_SCHEMA_ASYNC">()
    expectTypeOf(compressErrors.COMPRESS_URL_STATE_UNSERIALIZABLE({ reason: "circular" }).code).toEqualTypeOf<"COMPRESS_URL_STATE_UNSERIALIZABLE">()

    expectTypeOf<Encoding>().toEqualTypeOf<"zstd" | "br" | "gzip">()
    expectTypeOf<CompressMode>().toEqualTypeOf<"auto" | "always" | "off">()
    expectTypeOf<CompressOption>().toEqualTypeOf<boolean | CompressOptions>()
    expectTypeOf<CompressHost>().toEqualTypeOf<"node" | "cloudflare" | "vercel" | "netlify" | "deno">()

    expectTypeOf<CompressPolicy>().toEqualTypeOf<{
      compressor: "server" | "host" | "off"
      encodings: Encoding[]
      etag: boolean
      exclude: string[]
      threshold: number
    }>()
    expectTypeOf<CompressInstallOptions>().toMatchTypeOf<CompressPolicy & { dev?: boolean }>()
<<<<<<< ours
    expectTypeOf<keyof typeof RootEntry>().toEqualTypeOf<"createCompressor" | "notModified">()
=======
    expectTypeOf<keyof typeof RootEntry>().toEqualTypeOf<"createCompressor" | "etagMatches">()
    expectTypeOf<typeof RootEntry.etagMatches>().toEqualTypeOf<(ifNoneMatch: string, etag: string) => boolean>()
>>>>>>> theirs
    expectTypeOf<Compressor>().toEqualTypeOf<{
      respond(request: Request, response: Response): Promise<Response>
    }>()
    expectTypeOf<CompressorOptions>().toEqualTypeOf<{
      encodings?: Encoding[]
      threshold?: number
      etag?: boolean
    }>()
  })

  it("pins normalization, planning, runtime installer, and Vite plugin signatures", () => {
    expectTypeOf(normalizeCompressOptions(true)).toEqualTypeOf<NormalizedCompressOptions | undefined>()
    expectTypeOf(resolveCompressPlan(true, "node")).toEqualTypeOf<ResolvedCompressPlan | undefined>()
    expectTypeOf<ResolveCompressPlanOptions>().toEqualTypeOf<{ dev?: boolean }>()
    expectTypeOf<HubCompressContext>().toEqualTypeOf<{ host?: CompressHost }>()
    expectTypeOf(hubCompress).toEqualTypeOf<(options?: CompressOption, context?: HubCompressContext) => Plugin[]>()
    expectTypeOf(installWebCompress).toEqualTypeOf<(nitroApp: NitroAppLike, options: CompressInstallOptions) => void>()
    expectTypeOf(installNodeCompress).toEqualTypeOf<(nitroApp: NitroAppLike, options: CompressInstallOptions) => void>()
    expectTypeOf(installPublicWebCompress).toEqualTypeOf<(nitroApp: NitroAppLike, options?: InstallCompressOptions) => void>()
    expectTypeOf(installPublicNodeCompress).toEqualTypeOf<(nitroApp: NitroAppLike, options?: InstallCompressOptions) => void>()

    const plan: ResolvedCompressPlan | undefined = resolveCompressPlan({ mode: "auto" }, "node")
    if (plan) {
      expectTypeOf(plan).toMatchTypeOf<CompressPolicy>()
      expectTypeOf(plan.staticPrecompress).toEqualTypeOf<StaticPrecompressOptions | false>()
    }

    // @ts-expect-error "deflate" is not a supported encoding.
    const badEncoding: Encoding = "deflate"
    // @ts-expect-error "aws" is not a supported CompressHost.
    const badHost: CompressHost = "aws"
    void badEncoding
    void badHost
  })
})

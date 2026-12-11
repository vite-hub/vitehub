import { describe, expectTypeOf, it } from "vitest"

import type { Plugin } from "vite"

import type {
  CompressInstallOptions,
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
  compressRuntimeModule,
  hubCompress,
  normalizeCompressOptions,
  resolveCompressPolicy,
  resolveStaticPrecompress,
  type CompressErrorCode,
  type CompressHost,
  type NormalizedCompressOptions,
  type ResolvedCompressPlan,
  type StaticPrecompressOptions,
} from "../src/vite.ts"

describe("@vite-hub/compress types", () => {
  it("pins error codes and option/policy/compressor contracts", () => {
    expectTypeOf<CompressErrorCode>().toEqualTypeOf<"COMPRESS_OPTION_INVALID">()
    expectTypeOf(compressErrors.COMPRESS_OPTION_INVALID({ expected: "a boolean", option: "etag", value: 1 }).code).toEqualTypeOf<"COMPRESS_OPTION_INVALID">()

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
    expectTypeOf<Compressor>().toEqualTypeOf<{
      respond(request: Request, response: Response): Promise<Response>
    }>()
    expectTypeOf<CompressorOptions>().toEqualTypeOf<{
      encodings?: Encoding[]
      threshold?: number
      etag?: boolean
    }>()
  })

  it("pins normalization, planning, and Vite plugin signatures", () => {
    expectTypeOf<typeof compressRuntimeModule>().toEqualTypeOf<"@vite-hub/compress/runtime/install">()
    expectTypeOf(normalizeCompressOptions(true)).toEqualTypeOf<NormalizedCompressOptions | null>()
    expectTypeOf(resolveCompressPolicy(true, "node")).toEqualTypeOf<ResolvedCompressPlan | undefined>()
    expectTypeOf(resolveStaticPrecompress(true, "node")).toEqualTypeOf<StaticPrecompressOptions | false>()
    expectTypeOf(hubCompress()).toEqualTypeOf<Plugin[]>()

    const plan: ResolvedCompressPlan | undefined = resolveCompressPolicy({ mode: "auto" }, "node")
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

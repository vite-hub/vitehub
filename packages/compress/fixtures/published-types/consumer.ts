import { createCompressor, notModified } from "@vite-hub/compress"
import { installCompress } from "@vite-hub/compress/nitro"
import { decodeUrlState, encodeUrlState } from "@vite-hub/compress/url"
import { compressErrors, hubCompress, normalizeCompressOptions, resolveCompressPlan } from "@vite-hub/compress/vite"
import { useUrlState } from "@vite-hub/compress/vue"

import type { CompressDecision, CompressMode, CompressOption, CompressPolicy, CompressResult, Compressor, CompressorOptions, Encoding } from "@vite-hub/compress"
import type { CompressInstallOptions, InstallCompressOptions, NitroAppLike } from "@vite-hub/compress/nitro"
import type { CompressHost, ResolvedCompressPlan } from "@vite-hub/compress/vite"
import type { UseUrlStateOptions } from "@vite-hub/compress/vue"
import type { Ref } from "vue"

const encodings: Encoding[] = ["zstd", "br", "gzip"]
const mode: CompressMode = "always"
const compressorOptions: CompressorOptions = { encodings, etag: true, threshold: 1024 }
export const compressor: Compressor = createCompressor(compressorOptions)
export const early: Response | undefined = notModified(new Request("https://example.com/"), 'W/"1"')
export async function respond(request: Request, response: Response): Promise<Response> {
  return compressor.respond(request, response)
}
export async function inspect(request: Request, response: Response): Promise<CompressDecision> {
  const result: CompressResult = await compressor.respondWithDecision(request, response)
  return result.decision
}

const nitroApp: NitroAppLike = {
  fetch: async () => new Response("ok"),
}
const installOptions: InstallCompressOptions = { dev: false, encodings, etag: true, exclude: ["/health"], threshold: 1024 }
export const installPolicy: CompressInstallOptions = { compressor: "server", encodings, etag: true, exclude: [], threshold: 1024 }
installCompress(nitroApp)
installCompress(nitroApp, installOptions)
installCompress(nitroApp, installPolicy)

const option: CompressOption = { encodings: ["gzip"], mode }
const host: CompressHost = "cloudflare"
export const plan: ResolvedCompressPlan | undefined = resolveCompressPlan(option, host, { dev: false })
export const policy: CompressPolicy | undefined = plan
export const normalized = normalizeCompressOptions(true)
export const plugins = hubCompress(option, { host })
export const invalid = compressErrors.COMPRESS_OPTION_INVALID({ expected: "a boolean", option: "compress", value: 1 })

export const token: string = encodeUrlState({ page: 2 })
export const decoded: unknown = decodeUrlState(token, { maxBytes: 1024 })

const options: UseUrlStateOptions<{ page: number }> = { debounce: 100, hash: true, history: "push" }
export const filters: Ref<{ page: number }> = useUrlState("f", { page: 1 }, options)

// @ts-expect-error the request helpers are not public.
export { compressResponse } from "@vite-hub/compress"
// @ts-expect-error mode accepts "auto", "always", or "off".
export const badMode: CompressOption = { mode: "sometimes" }
// @ts-expect-error hosts are a closed list.
export const badHost: CompressHost = "heroku"
// @ts-expect-error useUrlState requires a key.
void useUrlState()

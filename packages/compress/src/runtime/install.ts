/**
 * Contract: Web and edge runtime installer for `@vite-hub/compress`.
 * Wraps `nitroApp.fetch` with response compression and ETag validation using Web `CompressionStream` codecs.
 * Probes codecs lazily inside the first request handler so `workerd` global-scope restrictions do not block startup.
 * Does not import `node:*`.
 */
import { createWebCodecs } from "../codecs.ts"
import { installCompressWithCodecs, type CompressInstallOptions, type NitroAppLike } from "./shared.ts"

export type { CompressInstallOptions, NitroAppLike }

/** Installs compression and ETag middleware on `nitroApp.fetch` using Web codecs. */
export function installCompress(nitroApp: NitroAppLike, options: CompressInstallOptions): void {
  installCompressWithCodecs(nitroApp, options, createWebCodecs)
}

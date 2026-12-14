/**
 * Contract: Web and edge Nitro installer entry (`@vite-hub/compress/nitro`).
 * Wraps `nitroApp.fetch` with response compression and ETag validation using Web `CompressionStream` codecs.
 * Probes codecs lazily inside the first request handler so `workerd` global-scope restrictions do not block startup.
 * Does not import `node:*`.
 */
import { createWebCodecs } from "./codecs.ts"
import {
  installCompressWithCodecs,
  resolveNitroInstallOptions,
  type CompressInstallOptions,
  type InstallCompressOptions,
  type NitroAppLike,
} from "./runtime/shared.ts"

export type { CompressInstallOptions, InstallCompressOptions, NitroAppLike }

/** Installs response compression and ETag middleware on `nitroApp.fetch` using Web codecs. */
export function installCompress(nitroApp: NitroAppLike, options?: InstallCompressOptions): void {
  installCompressWithCodecs(nitroApp, resolveNitroInstallOptions(options), createWebCodecs)
}

/**
 * Contract: Node.js Nitro installer entry (`@vite-hub/compress/nitro`).
 * Wraps `nitroApp.fetch` with response compression and ETag validation using `node:zlib` codecs.
 */
import { createZlibCodecs } from "./codecs.node.ts"
import {
  installCompressWithCodecs,
  resolveNitroInstallOptions,
  type CompressInstallOptions,
  type InstallCompressOptions,
  type NitroAppLike,
} from "./runtime/shared.ts"

export type { CompressInstallOptions, InstallCompressOptions, NitroAppLike }

/** Installs response compression and ETag middleware on `nitroApp.fetch` using `node:zlib` codecs. */
export function installCompress(nitroApp: NitroAppLike, options?: InstallCompressOptions): void {
  installCompressWithCodecs(nitroApp, resolveNitroInstallOptions(options), createZlibCodecs)
}

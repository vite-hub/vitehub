/**
 * Contract: Node.js runtime installer for `@vite-hub/compress`.
 * Wraps `nitroApp.fetch` with response compression and ETag validation using `node:zlib` codecs.
 */
import { createZlibCodecs } from "../codecs.node.ts"
import { installCompressWithCodecs, type CompressInstallOptions, type NitroAppLike } from "./shared.ts"

export type { CompressInstallOptions, NitroAppLike }

/** Installs compression and ETag middleware on `nitroApp.fetch` using `node:zlib` codecs. */
export function installCompress(nitroApp: NitroAppLike, options: CompressInstallOptions): void {
  installCompressWithCodecs(nitroApp, options, createZlibCodecs)
}

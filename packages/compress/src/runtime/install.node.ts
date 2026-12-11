/**
 * Contract: Node.js runtime installer for `@vite-hub/compress`.
 * Wraps `nitroApp.fetch` with response compression and ETag validation using `node:zlib` codecs.
 * Stub body until the runtime installer lands.
 */
import type { CompressInstallOptions, NitroAppLike } from "./shared.ts"

export type { CompressInstallOptions, NitroAppLike }

export function installCompress(_nitroApp: NitroAppLike, _options: CompressInstallOptions): void {}

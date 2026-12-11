/**
 * Contract: Web and edge runtime installer for `@vite-hub/compress`.
 * Wraps `nitroApp.fetch` with response compression and ETag validation using Web codecs.
 * Does not import `node:*`. Stub body until the runtime installer lands.
 */
import type { CompressInstallOptions, NitroAppLike } from "./shared.ts"

export type { CompressInstallOptions, NitroAppLike }

export function installCompress(_nitroApp: NitroAppLike, _options: CompressInstallOptions): void {}

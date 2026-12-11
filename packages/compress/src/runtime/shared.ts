/**
 * Contract: shared internal runtime types and helpers for `@vite-hub/compress` Nitro installers.
 * Defines `NitroAppLike`, `CompressInstallOptions`, and segment-boundary path prefix exclusion.
 * Not exported from the package root; does not import `node:*`.
 */
import type { CompressPolicy } from "../types.ts"

/** Minimal Nitro application surface needed to wrap `fetch`. */
export interface NitroAppLike {
  fetch?: unknown
}

/** Resolved compression policy passed by the generated Nitro plugin to `installCompress`. */
export interface CompressInstallOptions extends CompressPolicy {
  dev?: boolean
}

/**
 * Whether `pathname` matches any configured exclude prefix: either the exact path
 * or a subpath below it (for example `/api/stream` matches `/api/stream` and
 * `/api/stream/events`, but not `/api/streaming`).
 */
export function isExcludedPath(pathname: string, exclude: readonly string[]): boolean {
  return exclude.some((prefix) => {
    const path = prefix.replace(/\/+$/, "")
    return pathname === path || pathname.startsWith(`${path}/`)
  })
}

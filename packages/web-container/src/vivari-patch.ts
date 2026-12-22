/**
 * Exact-text patches for the files of `@vivari/core` that `prepareVivariAssets()` serves.
 *
 * Each patch replaces one text that must occur exactly once in its file. When a Vivari release changes that text, the
 * patch throws `WEB_CONTAINER_VIVARI_PATCH_FAILED` with the Vivari version, so a build never serves a file that is only
 * half patched. Each patch has a row in UPSTREAM.md and goes away when Vivari fixes the defect.
 *
 * - `processTagPatches` (process worker): `Object.prototype.toString.call(process)` is `[object process]`, as in Node.
 *   axios reads it to choose its Node adapter, and finds no adapter without it.
 * - `cookiePatches` (kernel worker): a `vv-http` message with `cookieWrites` puts `document.cookie` writes of a preview
 *   page into the cookie jar of the port, so the next request carries them.
 * - `serviceWorkerChecks` (sw.js): the functions of Vivari's service worker that the wrapper calls.
 */
import { webContainerErrorDiagnostics } from "./error-diagnostics.ts"

/** `[text to find, replacement]`. */
export type VivariPatch = readonly [from: string, to: string]

export const processTagPatches: readonly VivariPatch[] = [
  ["\tconst process = {\n\t\targv: [\"node\", ...argv],", "\tconst process = {\n\t\tget [Symbol.toStringTag]() { return \"process\"; },\n\t\targv: [\"node\", ...argv],"],
]

export const cookiePatches: readonly VivariPatch[] = [
  [
    "async handleHttpRequest(port, req) {",
    "async handleHttpRequest(port, req) {\n\t\tif (Array.isArray(req.cookieWrites)) { for (const [line, path] of req.cookieWrites) this._jarFor(port | 0).store(String(line), String(path)); return { status: 204, headers: {}, body: \"\" }; }",
  ],
]

export const serviceWorkerChecks: readonly VivariPatch[] = [
  ["async function handlePreview(event, port, ", "async function handlePreview(event, port, "],
  ["async function routeByClient(event, url) {", "async function routeByClient(event, url) {"],
]

/** Applies each patch to `source`. Throws `WEB_CONTAINER_VIVARI_PATCH_FAILED` when a text occurs zero or several times. */
export function applyVivariPatches(source: string, patches: readonly VivariPatch[], context: { file: string, version: string }): string {
  let patched = source
  for (const [from, to] of patches) {
    const found = patched.split(from).length - 1
    if (found !== 1) throw webContainerErrorDiagnostics.WEB_CONTAINER_VIVARI_PATCH_FAILED({ file: context.file, found, text: from.slice(0, 80), version: context.version })
    patched = patched.replace(from, () => to)
  }
  return patched
}

/**
 * Exact-text patches for the files of `@vivari/core` that `prepareVivariAssets()` serves.
 *
 * Each patch replaces one text that must occur exactly once in its file. When a Vivari release changes that text, the
 * patch throws `WEB_CONTAINER_VIVARI_PATCH_FAILED` with the Vivari version, so a build never serves a file that is only
 * half patched. Each patch has a row in UPSTREAM.md and goes away when Vivari fixes the defect.
 *
 * - `liveBindingPatches` (process worker): Vivari's ESM-to-CommonJS loader copies each import once, when the module
 *   links. In an import cycle the copy can be `undefined` while the exporting module does have the name. The patch
 *   throws Vivari's own "is not defined" ReferenceError there, and Vivari's retry compiles that one module with live
 *   bindings. A binding that changes from one defined value to another still keeps its first value.
 * - `processTagPatches` (process worker): `Object.prototype.toString.call(process)` is `[object process]`, as in Node.
 *   axios reads it to choose its Node adapter, and finds no adapter without it.
 * - `cookiePatches` (kernel worker): a `vv-http` message with `cookieWrites` puts `document.cookie` writes of a preview
 *   page into the cookie jar of the port, so the next request carries them.
 * - `serviceWorkerChecks` (sw.js): the functions of Vivari's service worker that the wrapper calls.
 */
import { webContainerErrorDiagnostics } from "./error-diagnostics.ts"

/** `[text to find, replacement]`. */
export type VivariPatch = readonly [from: string, to: string]

export const liveBindingPatches: readonly VivariPatch[] = [
  ["const deferredNamedConsts = [];", "const deferredNamedConsts = [], __vvLate = [];"],
  [
    `if (c.default) prelude.push("const " + c.default + "=__oc_def(" + m + ");");`,
    `if (c.default) { prelude.push("const " + c.default + "=__oc_def(" + m + ");"); __vvLate.push("(" + c.default + "===void 0&&'default' in Object(" + m + "))"); }`,
  ],
  [
    `\t\tfor (const nc of deferredNamedConsts) if (usedInBody(nc.local)) prelude.push("const " + nc.local + "=" + nc.m + "[" + JSON.stringify(nc.imported) + "];");\n\t}\n`,
    `\t\tfor (const nc of deferredNamedConsts) if (usedInBody(nc.local)) { prelude.push("const " + nc.local + "=" + nc.m + "[" + JSON.stringify(nc.imported) + "];"); __vvLate.push("(" + nc.local + "===void 0&&" + JSON.stringify(nc.imported) + " in Object(" + nc.m + "))"); }\n\t}\n\tif (__vvLate.length) prelude.push("if(" + __vvLate.join("||") + "){__oc_module.__vvLive=1;throw new ReferenceError('live binding is not defined');}");\n`,
  ],
  [
    "return wrapper.call(module.exports, module.exports, require, module);",
    "const __vvRet = wrapper.call(module.exports, module.exports, require, module);\n\t\t\t\tif (isAsync && module.__vvLive) { __vvRet.catch(() => {}); throw new ReferenceError(\"live binding is not defined\"); }\n\t\t\t\treturn __vvRet;",
  ],
]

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

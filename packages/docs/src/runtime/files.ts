import files from "#docs/files"

import type { DocsPackedFiles } from "../files.ts"

const decoder = new TextDecoder()
let unpacked: Promise<Uint8Array> | undefined

async function unpack(base64: string): Promise<Uint8Array> {
  const zlib = globalThis.process?.getBuiltinModule?.("node:zlib")
  const buffer = globalThis.process?.getBuiltinModule?.("node:buffer")
  if (zlib && buffer) {
    const bytes = zlib.gunzipSync(buffer.Buffer.from(base64, "base64"))
    return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  }
  const binary = atob(base64)
  const gzip = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index++) gzip[index] = binary.charCodeAt(index)
  return new Uint8Array(await new Response(new Response(gzip).body!.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer())
}

function packedFileRange(index: DocsPackedFiles["index"], store: string, file: string) {
  const ranges = Object.hasOwn(index, store) ? index[store]! : undefined
  return ranges && Object.hasOwn(ranges, file) ? ranges[file] : undefined
}

export function hasDocsFile(store: string, file: string): boolean {
  return "read" in files ? files.has(store, file) : packedFileRange(files.index, store, file) !== undefined
}

export async function docsFileExists(store: string, file: string): Promise<boolean> {
  if (!("read" in files)) return packedFileRange(files.index, store, file) !== undefined
  return typeof files.has === "function" ? files.has(store, file) : await files.read(store, file) !== null
}

/**
 * A Markdown file of a docs store: a content folder (`docs`, `docs-1`, ...) or the raw copies (`docs-raw`), or null.
 * A production build packs every file into one module. Nitro server assets would add one module per file, and
 * Cloudflare rejects a Worker upload with more than 5,000 modules. Development loads each file through Vite.
 * Nitro gives no build warning for that limit (https://github.com/nitrojs/nitro/issues/5149).
 */
export async function readDocsFile(store: string, file: string): Promise<string | null> {
  if ("read" in files) return await files.read(store, file)
  const range = packedFileRange(files.index, store, file)
  if (!range) return null
  const bytes = await (unpacked ??= unpack(files.packed))
  return decoder.decode(bytes.subarray(range[0], range[1]))
}

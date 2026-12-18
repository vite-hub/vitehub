import { internalErrorDiagnostics } from "./error-diagnostics.ts"

export interface TarEntry {
  readonly path: string
  readonly bytes: Uint8Array
  readonly name: Uint8Array
  readonly prefix: Uint8Array
  /** `0o644`, or `0o755` for an executable. */
  readonly mode: number
}

const encoder = new TextEncoder()
const blockSize = 512

/** Whether a path is relative and has no `\`, NUL, empty, `.` or `..` segment. */
export function isSafeRelativePath(path: string): boolean {
  return path !== "" && !path.includes("\\") && !path.includes("\0") && path.split("/").every(segment => segment !== "" && segment !== "." && segment !== "..")
}

/**
 * The archive entry of one file, or `undefined` when the path is not safe or does not fit a ustar header: at most 100
 * bytes after the last `/` that splits it, and at most 155 bytes before it.
 */
export function tarEntry(path: string, bytes: Uint8Array, mode: 0o644 | 0o755 = 0o644): TarEntry | undefined {
  if (!isSafeRelativePath(path)) return undefined
  const encoded = encoder.encode(path)
  if (encoded.length <= 100) return { bytes, mode, name: encoded, path, prefix: new Uint8Array() }
  for (let slash = encoded.indexOf(0x2F); slash !== -1 && slash <= 155; slash = encoded.indexOf(0x2F, slash + 1)) {
    if (encoded.length - slash - 1 <= 100) return { bytes, mode, name: encoded.subarray(slash + 1), path, prefix: encoded.subarray(0, slash) }
  }
  return undefined
}

function octal(value: number, length: number): Uint8Array {
  return encoder.encode(value.toString(8).padStart(length - 1, "0"))
}

/**
 * The entries as one uncompressed ustar archive, in the given order. Every entry is a regular file with owner 0 and time
 * 0, so the same files give the same bytes.
 */
export function tar(entries: readonly TarEntry[]): Uint8Array<ArrayBuffer> {
  const blocks = (size: number) => Math.ceil(size / blockSize) * blockSize
  const archive = new Uint8Array(entries.reduce((total, entry) => total + blockSize + blocks(entry.bytes.byteLength), 2 * blockSize))
  let offset = 0
  for (const entry of entries) {
    const header = archive.subarray(offset, offset + blockSize)
    header.set(entry.name, 0)
    header.set(octal(entry.mode, 8), 100)
    header.set(octal(0, 8), 108)
    header.set(octal(0, 8), 116)
    header.set(octal(entry.bytes.byteLength, 12), 124)
    header.set(octal(0, 12), 136)
    header.set(encoder.encode("        0"), 148)
    header.set(encoder.encode("ustar\u000000"), 257)
    header.set(entry.prefix, 345)
    header.set(encoder.encode(`${header.reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, "0")}\u0000 `), 148)
    archive.set(entry.bytes, offset + blockSize)
    offset += blockSize + blocks(entry.bytes.byteLength)
  }
  return archive
}

/** One regular file of an archive that {@link readTarGzip} read. */
export interface TarFile {
  path: string
  bytes: Uint8Array<ArrayBuffer>
  /** `0o755` when the archive gives the owner execute permission, otherwise `0o644`. */
  mode: 0o644 | 0o755
}

/** Limits of {@link readTarGzip}. */
export interface ReadTarGzipOptions {
  /** The most bytes that the archive may decompress to. Defaults to 64 MiB. */
  maxBytes?: number
}

const defaultMaxBytes = 64 * 1024 * 1024

async function gunzip(archive: Uint8Array<ArrayBuffer>, maxBytes: number): Promise<Uint8Array<ArrayBuffer>> {
  const reader = new Response(archive).body!.pipeThrough(new DecompressionStream("gzip")).getReader()
  const chunks: Uint8Array[] = []
  let length = 0
  for (;;) {
    const chunk = await reader.read().catch((cause: unknown) => {
      throw internalErrorDiagnostics.INTERNAL_TAR_INVALID({ cause, reason: "The archive is not valid gzip." })
    })
    if (chunk.done) break
    length += chunk.value.byteLength
    if (length > maxBytes) {
      await reader.cancel().catch(() => {})
      throw internalErrorDiagnostics.INTERNAL_TAR_INVALID({ reason: `The archive decompresses to more than ${maxBytes} bytes.` })
    }
    chunks.push(chunk.value)
  }
  const bytes = new Uint8Array(length)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes
}

/**
 * The regular files of a `.tar.gz`, in archive order, with web APIs only. The path joins the ustar `prefix` and `name`
 * as they are: the caller checks it, for example with {@link archivePackagePaths}. Directories, links and extended
 * headers are skipped. Throws `INTERNAL_TAR_INVALID` for an archive that is not gzip, decompresses to more than
 * `maxBytes`, or has an entry size that is not octal or runs past the end.
 */
export async function readTarGzip(archive: Uint8Array<ArrayBuffer>, options: ReadTarGzipOptions = {}): Promise<TarFile[]> {
  const bytes = await gunzip(archive, options.maxBytes ?? defaultMaxBytes)
  const decoder = new TextDecoder()
  const text = (offset: number, length: number) => decoder.decode(bytes.subarray(offset, offset + length)).replace(/\0.*$/s, "")
  const files: TarFile[] = []
  for (let offset = 0; offset + blockSize <= bytes.length && bytes[offset] !== 0;) {
    const field = text(offset + 124, 12).trim()
    const size = /^[0-7]*$/.test(field) ? Number.parseInt(field || "0", 8) : Number.NaN
    const end = offset + blockSize + size
    if (!Number.isSafeInteger(size) || end > bytes.length) {
      throw internalErrorDiagnostics.INTERNAL_TAR_INVALID({ reason: `The entry at byte ${offset} has the size ${JSON.stringify(field)}, which is not an octal number that fits in the archive.` })
    }
    const type = text(offset + 156, 1)
    if (type === "" || type === "0") {
      const mode = text(offset + 100, 8).trim()
      files.push({
        bytes: bytes.slice(offset + blockSize, end),
        mode: /^[0-7]+$/.test(mode) && Number.parseInt(mode, 8) & 0o100 ? 0o755 : 0o644,
        path: [text(offset + 345, 155), text(offset, 100)].filter(Boolean).join("/"),
      })
    }
    offset += blockSize + Math.ceil(size / blockSize) * blockSize
  }
  return files
}

/**
 * The package path of each archive path, in the same order, or `undefined` for a path that leaves the package root.
 * Leading `./` segments are removed, then one wrapper folder when every path is below the same safe folder, as
 * `npm pack` and GitHub archives have. A path is kept only when {@link isSafeRelativePath} accepts it.
 */
export function archivePackagePaths(paths: readonly string[]): Array<string | undefined> {
  const normalized = paths.map(path => path.replace(/^(?:\.\/)+/, ""))
  const [first] = normalized[0]?.split("/") ?? []
  const wrapped = first !== undefined && isSafeRelativePath(first) && normalized.every(path => path.startsWith(`${first}/`))
  return normalized.map((path) => {
    const inside = wrapped ? path.slice(first.length + 1) : path
    return isSafeRelativePath(inside) ? inside : undefined
  })
}

/** The entries as a `.tar.gz`, with web APIs only. The gzip encoder can vary across runtimes. */
export async function tarGzip(entries: readonly TarEntry[]): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await new Response(new Response(tar(entries)).body!.pipeThrough(new CompressionStream("gzip"))).arrayBuffer())
}

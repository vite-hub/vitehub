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

/** One file or directory of an archive that {@link readTarGzip} read. */
export interface TarFile {
  directory?: true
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
      throw internalErrorDiagnostics.INTERNAL_TAR_INVALID({ cause, field: "gzip data" })
    })
    if (chunk.done) break
    length += chunk.value.byteLength
    if (length > maxBytes) {
      await reader.cancel().catch(() => {})
      throw internalErrorDiagnostics.INTERNAL_TAR_INVALID({ field: `size (more than ${maxBytes} decompressed bytes)` })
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
 * The regular files of a `.tar.gz`, in archive order, with web APIs only. GNU and PAX paths override the ustar path.
 * The caller checks each path. Links are skipped. Directory entries are optional.
 */
export async function readTarGzip(archive: Uint8Array<ArrayBuffer>, options: boolean | ReadTarGzipOptions = false): Promise<TarFile[]> {
  const includeDirectories = options === true
  const bytes = await gunzip(archive, typeof options === "boolean" ? defaultMaxBytes : options.maxBytes ?? defaultMaxBytes)
  const decoder = new TextDecoder()
  const text = (offset: number, length: number) => decoder.decode(bytes.subarray(offset, offset + length)).replace(/\0.*$/s, "")
  const files: TarFile[] = []
  let longPath: string | undefined
  let pendingHeader = false
  for (let offset = 0; offset < bytes.length;) {
    if (offset + blockSize > bytes.length) {
      if (bytes.subarray(offset).some(byte => byte !== 0)) throw internalErrorDiagnostics.INTERNAL_TAR_INVALID({ field: "entry header" })
      break
    }
    if (bytes[offset] === 0) {
      if (bytes.subarray(offset, offset + blockSize).some(byte => byte !== 0)) throw internalErrorDiagnostics.INTERNAL_TAR_INVALID({ field: "entry header" })
      break
    }
    const field = text(offset + 124, 12).trim()
    const size = Number.parseInt(field, 8)
    if (!/^[0-7]+$/.test(field) || Math.ceil(size / blockSize) * blockSize > bytes.length - offset - blockSize) throw internalErrorDiagnostics.INTERNAL_TAR_INVALID({ field: "entry size" })
    const type = text(offset + 156, 1)
    const start = offset + blockSize
    const end = start + size
    if (type === "L") longPath = text(start, size)
    else if (type === "x") {
      for (let record = start; record < end;) {
        const space = bytes.indexOf(32, record)
        if (space < record || space >= end) throw internalErrorDiagnostics.INTERNAL_TAR_INVALID({ field: "extended header" })
        const length = Number(text(record, space - record))
        const next = record + length
        if (!Number.isSafeInteger(length) || next <= space + 1 || next > end || bytes[next - 1] !== 10) throw internalErrorDiagnostics.INTERNAL_TAR_INVALID({ field: "extended header" })
        const field = text(space + 1, next - space - 2)
        if (field.startsWith("path=")) longPath = field.slice(5)
        record = next
      }
    }
    else if (type === "" || type === "0" || (includeDirectories && type === "5")) {
      const mode = text(offset + 100, 8).trim()
      files.push({
        ...(type === "5" ? { directory: true as const } : {}),
        bytes: bytes.slice(start, end),
        mode: /^[0-7]+$/.test(mode) && Number.parseInt(mode, 8) & 0o100 ? 0o755 : 0o644,
        path: longPath ?? [text(offset + 345, 155), text(offset, 100)].filter(Boolean).join("/"),
      })
    }
    pendingHeader = type === "x" || type === "L"
    if (!pendingHeader) longPath = undefined
    offset += blockSize + Math.ceil(size / blockSize) * blockSize
  }
  if (pendingHeader) throw internalErrorDiagnostics.INTERNAL_TAR_INVALID({ field: "extended header" })
  return files
}

/** Strip leading ./ segments and one safe wrapper shared by all files. */
export function unwrapTarFiles(files: readonly TarFile[]): TarFile[] {
  const entries = files.map(entry => ({ ...entry, path: entry.path.replace(/^(?:\.\/)+/, "") }))
  const regular = entries.filter(entry => !entry.directory)
  const [first] = regular[0]?.path.split("/") ?? []
  if (!first || !isSafeRelativePath(first) || !regular.every(entry => entry.path.startsWith(`${first}/`))) return entries
  return entries.map(entry => entry.path.startsWith(`${first}/`) ? { ...entry, path: entry.path.slice(first.length + 1).replace(/^(?:\.\/)+/, "") } : entry)
}

/** The entries as a `.tar.gz`, with web APIs only. The gzip encoder can vary across runtimes. */
export async function tarGzip(entries: readonly TarEntry[]): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await new Response(new Response(tar(entries)).body!.pipeThrough(new CompressionStream("gzip"))).arrayBuffer())
}

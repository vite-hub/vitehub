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
const decoder = new TextDecoder()
const blockSize = 512
const emptyPrefix = new Uint8Array(0)
const zeroOctal8 = encoder.encode("0000000")
const zeroOctal12 = encoder.encode("00000000000")
const checksumPlaceholder = encoder.encode("        0")
const ustarMagic = encoder.encode("ustar\u000000")
const zeroPadding = new Uint8Array(blockSize)
const endOfArchive = new Uint8Array(2 * blockSize)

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
  if (encoded.length <= 100) return { bytes, mode, name: encoded, path, prefix: emptyPrefix }
  for (let slash = encoded.indexOf(0x2F); slash !== -1 && slash <= 155; slash = encoded.indexOf(0x2F, slash + 1)) {
    if (encoded.length - slash - 1 <= 100) return { bytes, mode, name: encoded.subarray(slash + 1), path, prefix: encoded.subarray(0, slash) }
  }
  return undefined
}

function writeOctal(target: Uint8Array, offset: number, value: number, digits: number): void {
  let remaining = value
  for (let i = digits - 1; i >= 0; i--) {
    target[offset + i] = 48 + (remaining & 7)
    remaining = Math.floor(remaining / 8)
  }
}

function writeTarHeader(header: Uint8Array, entry: TarEntry): void {
  header.set(entry.name, 0)
  writeOctal(header, 100, entry.mode, 7)
  header.set(zeroOctal8, 108)
  header.set(zeroOctal8, 116)
  writeOctal(header, 124, entry.bytes.byteLength, 11)
  header.set(zeroOctal12, 136)
  header.set(checksumPlaceholder, 148)
  header.set(ustarMagic, 257)
  if (entry.prefix.byteLength > 0) header.set(entry.prefix, 345)
  let sum = 0
  for (let i = 0; i < blockSize; i++) sum += header[i]!
  writeOctal(header, 148, sum, 6)
  header[154] = 0
  header[155] = 32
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
    writeTarHeader(archive.subarray(offset, offset + blockSize), entry)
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

function decodeHeaderField(header: Uint8Array, offset: number, length: number): string {
  const end = offset + length
  let limit = offset
  while (limit < end && header[limit] !== 0) limit++
  return limit === offset ? "" : decoder.decode(header.subarray(offset, limit))
}

/**
 * The regular files of a `.tar.gz`, in archive order, with web APIs only. GNU and PAX paths override the ustar path.
 * The caller checks each path. Links are skipped. Directory entries are optional.
 */
export async function readTarGzip(archive: Uint8Array<ArrayBuffer>, options: boolean | ReadTarGzipOptions = false): Promise<TarFile[]> {
  const includeDirectories = options === true
  const maxBytes = typeof options === "boolean" ? defaultMaxBytes : options.maxBytes ?? defaultMaxBytes
  const reader = new Response(archive).body!.pipeThrough(new DecompressionStream("gzip")).getReader()
  let chunk: Uint8Array = new Uint8Array()
  let total = 0
  async function read(size: number) {
    const result = new Uint8Array(size)
    let filled = 0
    while (filled < size) {
      if (!chunk.length) {
        const next = await reader.read().catch((cause: unknown) => {
          throw internalErrorDiagnostics.INTERNAL_TAR_INVALID({ cause, field: "gzip data" })
        })
        if (next.done) break
        chunk = next.value
        total += chunk.length
        if (total > maxBytes) throw internalErrorDiagnostics.INTERNAL_TAR_INVALID({ field: `size (more than ${maxBytes} decompressed bytes)` })
      }
      const take = Math.min(size - filled, chunk.length)
      result.set(chunk.subarray(0, take), filled)
      filled += take
      chunk = chunk.subarray(take)
    }
    return result.subarray(0, filled)
  }
  try {
    const files: TarFile[] = []
    let longPath: string | undefined
    let pendingHeader = false
    for (;;) {
      const header = await read(blockSize)
      if (header.length < blockSize || header[0] === 0) {
        if (header.some(byte => byte !== 0)) throw internalErrorDiagnostics.INTERNAL_TAR_INVALID({ field: "entry header" })
        let trailing
        do { trailing = await read(65536) } while (trailing.length)
        break
      }
      const field = decodeHeaderField(header, 124, 12).trim()
      const size = Number.parseInt(field, 8)
      if (!/^[0-7]+$/.test(field) || Math.ceil(size / blockSize) * blockSize > maxBytes - total + chunk.length) throw internalErrorDiagnostics.INTERNAL_TAR_INVALID({ field: "entry size" })
      const type = decodeHeaderField(header, 156, 1)
      const bytes = await read(size)
      const padding = (blockSize - size % blockSize) % blockSize
      if (bytes.length !== size || (await read(padding)).length !== padding) throw internalErrorDiagnostics.INTERNAL_TAR_INVALID({ field: "entry size" })
      const text = (offset: number, length: number) => decodeHeaderField(bytes, offset, length)
      const start = 0
      const end = size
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
        const mode = decodeHeaderField(header, 100, 8).trim()
        files.push({
          ...(type === "5" ? { directory: true as const } : {}),
          bytes,
          mode: /^[0-7]+$/.test(mode) && Number.parseInt(mode, 8) & 0o100 ? 0o755 : 0o644,
          path: longPath ?? [decodeHeaderField(header, 345, 155), decodeHeaderField(header, 0, 100)].filter(Boolean).join("/"),
        })
      }
      pendingHeader = type === "x" || type === "L"
      if (!pendingHeader) longPath = undefined
    }
    if (pendingHeader) throw internalErrorDiagnostics.INTERNAL_TAR_INVALID({ field: "extended header" })
    return files
  }
  finally {
    await reader.cancel().catch(() => {})
  }
}

/** Strip leading ./ segments and one safe wrapper shared by all files. */
export function unwrapTarFiles(files: readonly TarFile[]): TarFile[] {
  const entries = files.map(entry => ({ ...entry, path: entry.path.replace(/^(?:\.\/)+/, "") }))
  const regular = entries.filter(entry => !entry.directory)
  const [first] = regular[0]?.path.split("/") ?? []
  if (!first || !isSafeRelativePath(first) || !regular.every(entry => entry.path.startsWith(`${first}/`))) return entries
  return entries.map(entry => entry.path.startsWith(`${first}/`) ? { ...entry, path: entry.path.slice(first.length + 1).replace(/^(?:\.\/)+/, "") } : entry)
}

const tarStreamBatchSize = 64 * 1024

/** The entries as a `.tar.gz`, with web APIs only. The gzip encoder can vary across runtimes. */
export async function tarGzip(entries: readonly TarEntry[]): Promise<Uint8Array<ArrayBuffer>> {
  let index = 0
  const stream = new ReadableStream<Uint8Array<ArrayBuffer>>({
    pull(controller) {
      if (index >= entries.length) {
        controller.enqueue(endOfArchive)
        controller.close()
        return
      }
      const batch = new Uint8Array(tarStreamBatchSize)
      let offset = 0
      while (index < entries.length) {
        const entry = entries[index]!
        const size = entry.bytes.byteLength
        const paddedSize = Math.ceil(size / blockSize) * blockSize
        const total = blockSize + paddedSize
        if (offset > 0 && offset + total > tarStreamBatchSize) break
        if (total > tarStreamBatchSize) {
          index++
          const header = new Uint8Array(blockSize)
          writeTarHeader(header, entry)
          controller.enqueue(header)
          controller.enqueue(entry.bytes.slice())
          const remainder = size % blockSize
          if (remainder !== 0) controller.enqueue(zeroPadding.subarray(0, blockSize - remainder))
          return
        }
        index++
        writeTarHeader(batch.subarray(offset, offset + blockSize), entry)
        if (size > 0) batch.set(entry.bytes, offset + blockSize)
        offset += total
      }
      if (index >= entries.length && offset + endOfArchive.byteLength <= tarStreamBatchSize) {
        offset += endOfArchive.byteLength
        controller.enqueue(batch.subarray(0, offset))
        controller.close()
        return
      }
      controller.enqueue(batch.subarray(0, offset))
    },
  })
  return new Uint8Array(await new Response(stream.pipeThrough(new CompressionStream("gzip"))).arrayBuffer())
}

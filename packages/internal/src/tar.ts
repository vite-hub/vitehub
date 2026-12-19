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

function decodeHeaderField(header: Uint8Array, offset: number, length: number): string {
  const end = offset + length
  let limit = offset
  while (limit < end && header[limit] !== 0) limit++
  return limit === offset ? "" : decoder.decode(header.subarray(offset, limit))
}

/**
 * The regular files of a `.tar.gz`, in archive order, with web APIs only. The path joins the ustar `prefix` and `name`
 * as they are: the caller checks it, for example with {@link archivePackagePaths}. Directories, links and extended
 * headers are skipped. Throws `INTERNAL_TAR_INVALID` for an archive that is not gzip, decompresses to more than
 * `maxBytes`, or has an entry size that is not octal or runs past the end.
 */
export async function readTarGzip(archive: Uint8Array<ArrayBuffer>, options: ReadTarGzipOptions = {}): Promise<TarFile[]> {
  const maxBytes = options.maxBytes ?? defaultMaxBytes
  const reader = new Response(archive).body!.pipeThrough(new DecompressionStream("gzip")).getReader()
  const files: TarFile[] = []
  const header = new Uint8Array(blockSize)
  let headerFilled = 0
  let entryOffset = 0
  let totalBytes = 0
  let doneParsing = false
  let fileBytes: Uint8Array<ArrayBuffer> | undefined
  let fileFilled = 0
  let fileRemaining = 0
  let paddingRemaining = 0
  let invalidSizeError: { offset: number, field: string } | undefined

  const fail = async (reason: string, cause?: unknown): Promise<never> => {
    await reader.cancel().catch(() => {})
    throw internalErrorDiagnostics.INTERNAL_TAR_INVALID(cause === undefined ? { reason } : { cause, reason })
  }

  for (;;) {
    const chunk = await reader.read().catch((cause: unknown) => {
      throw internalErrorDiagnostics.INTERNAL_TAR_INVALID({ cause, reason: "The archive is not valid gzip." })
    })
    if (chunk.done) break
    const data = chunk.value
    totalBytes += data.byteLength
    if (totalBytes > maxBytes) await fail(`The archive decompresses to more than ${maxBytes} bytes.`)
    if (doneParsing || invalidSizeError) continue

    let pos = 0
    while (pos < data.byteLength) {
      if (fileRemaining > 0) {
        const take = Math.min(fileRemaining, data.byteLength - pos)
        if (fileBytes) {
          fileBytes.set(data.subarray(pos, pos + take), fileFilled)
          fileFilled += take
        }
        fileRemaining -= take
        pos += take
        if (fileRemaining === 0) fileBytes = undefined
        continue
      }
      if (paddingRemaining > 0) {
        const skip = Math.min(paddingRemaining, data.byteLength - pos)
        paddingRemaining -= skip
        pos += skip
        continue
      }

      let hdr: Uint8Array
      let hdrOffset = 0
      if (headerFilled === 0 && pos + blockSize <= data.byteLength) {
        hdr = data
        hdrOffset = pos
        pos += blockSize
      }
      else {
        const need = blockSize - headerFilled
        const take = Math.min(need, data.byteLength - pos)
        header.set(data.subarray(pos, pos + take), headerFilled)
        headerFilled += take
        pos += take
        if (headerFilled < blockSize) continue
        headerFilled = 0
        hdr = header
      }

      if (hdr[hdrOffset] === 0) {
        doneParsing = true
        break
      }
      const field = decodeHeaderField(hdr, hdrOffset + 124, 12).trim()
      const size = /^[0-7]*$/.test(field) ? Number.parseInt(field || "0", 8) : Number.NaN
      if (!Number.isSafeInteger(size) || size < 0 || entryOffset + blockSize + size > maxBytes) {
        invalidSizeError = { field, offset: entryOffset }
        break
      }
      const type = decodeHeaderField(hdr, hdrOffset + 156, 1)
      const keep = type === "" || type === "0"
      const remainder = size % blockSize
      const pad = remainder === 0 ? 0 : blockSize - remainder
      if (keep) {
        const mode = decodeHeaderField(hdr, hdrOffset + 100, 8).trim()
        const prefix = decodeHeaderField(hdr, hdrOffset + 345, 155)
        const name = decodeHeaderField(hdr, hdrOffset, 100)
        const path = prefix ? (name ? `${prefix}/${name}` : prefix) : name
        const normalizedMode: 0o644 | 0o755 = /^[0-7]+$/.test(mode) && Number.parseInt(mode, 8) & 0o100 ? 0o755 : 0o644
        if (size <= data.byteLength - pos) {
          files.push({ bytes: data.slice(pos, pos + size), mode: normalizedMode, path })
          pos += size
          const skip = Math.min(pad, data.byteLength - pos)
          pos += skip
          paddingRemaining = pad - skip
          entryOffset += blockSize + size + pad
          continue
        }
        const bytes = new Uint8Array(size)
        files.push({ bytes, mode: normalizedMode, path })
        fileBytes = bytes
        fileFilled = 0
      }
      fileRemaining = size
      paddingRemaining = pad
      entryOffset += blockSize + size + pad
    }
  }

  if (invalidSizeError) {
    throw internalErrorDiagnostics.INTERNAL_TAR_INVALID({
      reason: `The entry at byte ${invalidSizeError.offset} has the size ${JSON.stringify(invalidSizeError.field)}, which is not an octal number that fits in the archive.`,
    })
  }
  if (fileRemaining > 0) {
    throw internalErrorDiagnostics.INTERNAL_TAR_INVALID({
      reason: `The entry at byte ${entryOffset} has a size that runs past the end of the archive.`,
    })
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

/* Reads ZIP entries as bytes after checking their paths, sizes, and checksums. */
import { mapWithLimit } from "../concurrency.ts"
import { internalErrorDiagnostics } from "../error-diagnostics.ts"
import { isProjectPath } from "./paths.ts"

const invalidZip = (reason: string) => internalErrorDiagnostics.INTERNAL_ZIP_INVALID({ reason })
const zipUtf8Decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
const zipInflateConcurrency = 16

/** The caps of `readZipFiles`. A zip over a cap is refused. */
export interface ZipReadLimits {
  /** The most files. Defaults to 2000. */
  files?: number
  /** The most bytes of one file after it is inflated. Defaults to 8 MiB. */
  fileBytes?: number
  /** The most bytes of all files after they are inflated. Defaults to 32 MiB. */
  totalBytes?: number
}

const crcTable = Array.from({ length: 256 }, (_, index) => {
  let value = index
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xEDB88320 ^ (value >>> 1) : value >>> 1
  return value >>> 0
})

function crc32(data: Uint8Array): number {
  let crc = 0xFFFFFFFF
  for (const byte of data) crc = crcTable[(crc ^ byte) & 0xFF]! ^ (crc >>> 8)
  return (crc ^ 0xFFFFFFFF) >>> 0
}

function readNodeZlib() {
  return globalThis.process?.getBuiltinModule?.("node:zlib")
}

type NodeInflateRaw = NonNullable<NonNullable<ReturnType<typeof readNodeZlib>>["inflateRaw"]>

function inflateRawNode(inflate: NodeInflateRaw, data: Uint8Array, limit: number): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    inflate(data, { maxOutputLength: Math.max(1, limit) }, (error, result) => {
      if (error) {
        const code = "code" in error ? error.code : undefined
        reject(invalidZip(code === "ERR_BUFFER_TOO_LARGE" ? "A file in the zip is too big." : "The zip data is damaged."))
        return
      }
      if (result.byteLength > limit) {
        reject(invalidZip("A file in the zip is too big."))
        return
      }
      resolve(new Uint8Array(result.buffer, result.byteOffset, result.byteLength))
    })
  })
}

async function inflateRawWeb(data: Uint8Array<ArrayBuffer>, limit: number): Promise<Uint8Array> {
  const reader = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  let tooBig = false
  try {
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
      size += chunk.value.byteLength
      if (size > limit) {
        tooBig = true
        await reader.cancel()
        throw invalidZip("A file in the zip is too big.")
      }
      chunks.push(chunk.value)
    }
  }
  catch (error) {
    if (tooBig) throw error
    throw invalidZip("The zip data is damaged.")
  }
  if (chunks.length === 1) return chunks[0]!
  const out = new Uint8Array(size)
  let position = 0
  for (const chunk of chunks) {
    out.set(chunk, position)
    position += chunk.length
  }
  return out
}

interface ParsedZipEntry {
  checksum: number
  method: 0 | 8
  name: string
  packed: number
  size: number
  start: number
}

/**
 * Reads the files of a stored or deflated `.zip`. It refuses a zip that has a symlink, an encrypted file, an
 * unsafe path (`..`, an absolute path, `:`, a backslash), a duplicate path, a bad checksum, or
 * more than the caps in `limits`. Folder entries are skipped. It runs in browsers and in Node without Node built-ins.
 */
export async function readZipFiles(bytes: Uint8Array, limits: ZipReadLimits = {}): Promise<Record<string, Uint8Array>> {
  const { files: maxFiles = 2000, fileBytes = 8 * 2 ** 20, totalBytes = 32 * 2 ** 20 } = limits
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let end = -1
  for (let index = bytes.length - 22; index >= Math.max(0, bytes.length - 22 - 0xFFFF); index--) {
    if (view.getUint32(index, true) === 0x06054B50) { end = index; break }
  }
  if (end < 0) throw invalidZip("This is not a zip file.")
  const count = view.getUint16(end + 10, true)
  if (count > maxFiles) throw invalidZip("The zip has too many files.")
  let position = view.getUint32(end + 16, true)
  const seen = new Set<string>()
  const entries: ParsedZipEntry[] = []
  let total = 0
  for (let entry = 0; entry < count; entry++) {
    if (position + 46 > bytes.length || view.getUint32(position, true) !== 0x02014B50) throw invalidZip("The zip directory is damaged.")
    const flags = view.getUint16(position + 8, true)
    const method = view.getUint16(position + 10, true)
    const checksum = view.getUint32(position + 16, true)
    const packed = view.getUint32(position + 20, true)
    const size = view.getUint32(position + 24, true)
    const nameLength = view.getUint16(position + 28, true)
    const extraLength = view.getUint16(position + 30, true)
    const commentLength = view.getUint16(position + 32, true)
    const attributes = view.getUint32(position + 38, true)
    const offset = view.getUint32(position + 42, true)
    if (position + 46 + nameLength + extraLength + commentLength > bytes.length) throw invalidZip("The zip directory is damaged.")
    const name = zipUtf8Decoder.decode(bytes.subarray(position + 46, position + 46 + nameLength))
    position += 46 + nameLength + extraLength + commentLength
    const mode = attributes >>> 16
    if ((mode & 0o170000) === 0o120000) throw invalidZip(`The zip has a symlink: ${name}`)
    if (name.endsWith("/")) continue
    if (flags & 1) throw invalidZip(`The zip has an encrypted file: ${name}`)
    if (!isProjectPath(name)) throw invalidZip(`The zip has an unsafe path: ${name}`)
    if (seen.has(name)) throw invalidZip(`The zip has the path twice: ${name}`)
    seen.add(name)
    if (method !== 0 && method !== 8) throw invalidZip(`The zip uses an unsupported method for ${name}.`)
    if (size > fileBytes || (total += size) > totalBytes) throw invalidZip("The zip is too big.")
    if (offset + 30 > bytes.length || view.getUint32(offset, true) !== 0x04034B50) throw invalidZip("The zip directory is damaged.")
    const start = offset + 30 + view.getUint16(offset + 26, true) + view.getUint16(offset + 28, true)
    if (start + packed > bytes.length) throw invalidZip("The zip is cut short.")
    entries.push({ checksum, method, name, packed, size, start })
  }
  const nodeZlib = readNodeZlib()
  const computeCrc32 = nodeZlib?.crc32 ?? crc32
  const output: (Uint8Array | undefined)[] = Array.from({ length: entries.length })
  const deflatedIndices: number[] = []
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index]!
    if (entry.method === 8) {
      deflatedIndices.push(index)
      continue
    }
    const data = bytes.slice(entry.start, entry.start + entry.packed)
    if (data.length !== entry.size || computeCrc32(data) !== entry.checksum) throw invalidZip(`The checksum of ${entry.name} is wrong.`)
    output[index] = data
  }
  if (deflatedIndices.length > 0) {
    const nodeInflate = nodeZlib?.inflateRaw
    await mapWithLimit(deflatedIndices, zipInflateConcurrency, async (index) => {
      const entry = entries[index]!
      const data = nodeInflate
        ? await inflateRawNode(nodeInflate, bytes.subarray(entry.start, entry.start + entry.packed), entry.size)
        : await inflateRawWeb(bytes.slice(entry.start, entry.start + entry.packed), entry.size)
      if (data.length !== entry.size || computeCrc32(data) !== entry.checksum) throw invalidZip(`The checksum of ${entry.name} is wrong.`)
      output[index] = data
    })
  }
  const result = new Map<string, Uint8Array>()
  for (let index = 0; index < entries.length; index++) result.set(entries[index]!.name, output[index]!)
  return Object.fromEntries(result)
}

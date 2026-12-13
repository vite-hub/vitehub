/* Reads ZIP entries as bytes after checking their paths, sizes, and checksums. */
import { internalErrorDiagnostics } from "../error-diagnostics.ts"
import { isProjectPath } from "./paths.ts"

const invalidZip = (reason: string) => internalErrorDiagnostics.INTERNAL_ZIP_INVALID({ reason })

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

async function inflateRaw(data: Uint8Array<ArrayBuffer>, limit: number): Promise<Uint8Array> {
  const reader = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
    size += chunk.value.byteLength
    if (size > limit) {
      await reader.cancel()
      throw invalidZip("A file in the zip is too big.")
    }
    chunks.push(chunk.value)
  }
  const out = new Uint8Array(size)
  let position = 0
  for (const chunk of chunks) {
    out.set(chunk, position)
    position += chunk.length
  }
  return out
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
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
  const result = new Map<string, Uint8Array>()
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
    const name = decoder.decode(bytes.subarray(position + 46, position + 46 + nameLength))
    position += 46 + nameLength + extraLength + commentLength
    const mode = attributes >>> 16
    if ((mode & 0o170000) === 0o120000) throw invalidZip(`The zip has a symlink: ${name}`)
    if (name.endsWith("/")) continue
    if (flags & 1) throw invalidZip(`The zip has an encrypted file: ${name}`)
    if (!isProjectPath(name)) throw invalidZip(`The zip has an unsafe path: ${name}`)
    if (result.has(name)) throw invalidZip(`The zip has the path twice: ${name}`)
    if (method !== 0 && method !== 8) throw invalidZip(`The zip uses an unsupported method for ${name}.`)
    if (size > fileBytes || (total += size) > totalBytes) throw invalidZip("The zip is too big.")
    if (offset + 30 > bytes.length || view.getUint32(offset, true) !== 0x04034B50) throw invalidZip("The zip directory is damaged.")
    const start = offset + 30 + view.getUint16(offset + 26, true) + view.getUint16(offset + 28, true)
    if (start + packed > bytes.length) throw invalidZip("The zip is cut short.")
    const raw = bytes.slice(start, start + packed)
    const data = method === 0 ? raw : await inflateRaw(raw, size)
    if (data.length !== size || crc32(data) !== checksum) throw invalidZip(`The checksum of ${name} is wrong.`)
    result.set(name, data)
  }
  return Object.fromEntries(result)
}

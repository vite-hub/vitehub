/* Hash an open file in bounded blocks. The caller owns the file handle. */
import type { FileHandle } from "node:fs/promises"
import { createHash } from "node:crypto"

export async function hashFileContents(file: FileHandle, size: number) {
  const hash = createHash("sha256")
  const buffer = new Uint8Array(Math.min(size, 128 * 1024))
  let offset = 0
  while (offset < size) {
    const { bytesRead } = await file.read(buffer)
    if (!bytesRead) break
    hash.update(buffer.subarray(0, bytesRead))
    offset += bytesRead
  }
  return hash.digest("hex")
}

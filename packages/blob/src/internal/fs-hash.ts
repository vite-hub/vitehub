import { createHash } from "node:crypto"
import { open } from "node:fs/promises"

export function sha256(bytes: Uint8Array) {
  return createHash("sha256").update(bytes).digest("hex")
}

export async function sha256File(path: string, size = Number.POSITIVE_INFINITY) {
  const hash = createHash("sha256")
  const buffer = new Uint8Array(Math.min(size, 128 * 1024))
  await using file = await open(path, "r")
  let offset = 0
  while (offset < size) {
    const { bytesRead } = await file.read(buffer)
    if (!bytesRead) break
    hash.update(buffer.subarray(0, bytesRead))
    offset += bytesRead
  }
  return hash.digest("hex")
}

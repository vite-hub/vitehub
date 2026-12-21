import type { BigIntStats } from "node:fs"
import { createHash } from "node:crypto"
import { constants } from "node:fs"
import { open } from "node:fs/promises"
import { Readable } from "node:stream"

import type { BlobDriverByteRange } from "../types.ts"
import { checkBlobReadSize } from "./bounded-read.ts"
import { byteRangeBounds } from "./byte-range.ts"

const readFlags = constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0)

export function fileVersion(stats: BigIntStats) {
  return `${stats.dev}:${stats.ino}:${stats.size}:${stats.mtimeNs}:${stats.ctimeNs}`
}

export async function readBoundedPayload(path: string, pathname: string, maxBytes: number, stats: BigIntStats) {
  const size = Number(stats.size)
  checkBlobReadSize(pathname, maxBytes, size)
  await using file = await open(path, readFlags)
  if (fileVersion(await file.stat({ bigint: true })) !== fileVersion(stats)) return
  const bytes = new Uint8Array(size)
  let offset = 0
  while (offset < size) {
    const { bytesRead } = await file.read(bytes, offset, Math.min(size - offset, 512 * 1024))
    if (!bytesRead) return
    offset += bytesRead
  }
  return bytes
}

export async function sha256File(path: string) {
  const hash = createHash("sha256")
  await using file = await open(path, readFlags)
  for await (const chunk of file.createReadStream({ autoClose: false })) hash.update(chunk)
  return hash.digest("hex")
}

export async function streamPayload(path: string, stats: BigIntStats, range?: BlobDriverByteRange) {
  const file = await open(path, readFlags)
  let streaming = false
  try {
    if (fileVersion(await file.stat({ bigint: true })) !== fileVersion(stats)) return
    const size = Number(stats.size)
    const bounds = range ? byteRangeBounds(range, size) : size > 0 ? { start: 0, end: size - 1 } : undefined
    if (!bounds) return new Blob([]).stream()
    // SAFETY: Node returns a Web stream of Buffer chunks, which are Uint8Arrays. The Node and DOM BYOB reader types differ.
    const body = Readable.toWeb(file.createReadStream(bounds)) as ReadableStream<Uint8Array>
    streaming = true
    return body
  }
  finally {
    if (!streaming) await file.close()
  }
}

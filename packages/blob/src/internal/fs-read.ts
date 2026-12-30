import type { BigIntStats } from "node:fs"
import { constants } from "node:fs"
import { copyFile, open } from "node:fs/promises"
import { Readable } from "node:stream"

import type { BlobDriverByteRange } from "../types.ts"
import { blobErrorDiagnostics } from "../error-diagnostics.ts"
import { checkBlobReadSize } from "./bounded-read.ts"
import { byteRangeBounds } from "./byte-range.ts"
import { hashFileContents } from "./fs-hash.ts"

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

export async function sha256File(path: string, size = Number.POSITIVE_INFINITY) {
  await using file = await open(path, readFlags)
  return await hashFileContents(file, size)
}

const sourceChanged = new Error("Copy source changed")

export async function retryCopy<T>(copy: () => Promise<T>): Promise<T> {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await copy()
    }
    catch (error) {
      if (error !== sourceChanged) throw error
    }
  }
  throw blobErrorDiagnostics.BLOB_OBJECT_CHANGED_DURING_READ({ step: "contents" })
}

export async function copyPayload(path: string, temporary: string, expectedHash: string) {
  await copyFile(path, temporary, constants.COPYFILE_EXCL)
  const hash = await sha256File(temporary)
  if (hash !== expectedHash) throw sourceChanged
  return hash
}

export async function streamPayload(path: string, stats: BigIntStats, range?: BlobDriverByteRange) {
  const file = await open(path, readFlags)
  let streaming = false
  try {
    if (fileVersion(await file.stat({ bigint: true })) !== fileVersion(stats)) return
    const size = Number(stats.size)
    const bounds = range ? byteRangeBounds(range, size) : size > 0 ? { start: 0, end: size - 1 } : undefined
    if (!bounds) return new Blob([]).stream()
    // SAFETY: An unencoded file stream yields bytes. Node returns a native web stream but declares its own stream type.
    const body = Readable.toWeb(file.createReadStream(bounds)) as ReadableStream<Uint8Array>
    streaming = true
    return body
  }
  finally {
    if (!streaming) await file.close()
  }
}

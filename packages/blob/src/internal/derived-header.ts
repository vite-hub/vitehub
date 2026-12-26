const maxDerivedHeaderBytes = 64 * 1024
const derivedHeaderOverheadBytes = 1024

/** Returns whether a transform key's cached header fits within the streaming header bound. */
export function fitsDerivedStreamHeader(key: string, fingerprint: string): boolean {
  if (key.length * 6 + fingerprint.length + derivedHeaderOverheadBytes <= maxDerivedHeaderBytes) return true
  const encoded = new TextEncoder().encode(JSON.stringify({ fingerprint, key, type: "" }))
  return encoded.byteLength + derivedHeaderOverheadBytes <= maxDerivedHeaderBytes
}

function toBytes(value: unknown): Uint8Array | undefined {
  return ArrayBuffer.isView(value) ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength) : undefined
}

async function ignoreStreamCleanup(promise: Promise<unknown> | undefined): Promise<void> {
  try {
    await promise
  }
  catch {
    // Cleanup errors do not matter after the stream settles or fails.
  }
}

export interface DerivedStreamHeader {
  body: ReadableStream<Uint8Array>
  bodyOffset: number
  text: string
}

/** Read the newline-delimited metadata without decoding the cached response body. */
export async function readDerivedHeader(body: Blob): Promise<{ text: string, bodyOffset: number } | undefined> {
  const decoder = new TextDecoder()
  let text = ""
  for (let offset = 0; offset < body.size; offset += 4096) {
    const chunk = new Uint8Array(await body.slice(offset, offset + 4096).arrayBuffer())
    const boundary = chunk.indexOf(10)
    if (boundary >= 0) {
      text += decoder.decode(chunk.subarray(0, boundary))
      return { text, bodyOffset: offset + boundary + 1 }
    }
    text += decoder.decode(chunk, { stream: true })
  }
  return undefined
}

/** Peel the newline-delimited metadata from a stream and return the remaining body bytes without buffering them. */
export async function readDerivedStreamHeader(stream: ReadableStream): Promise<DerivedStreamHeader | undefined> {
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  let text = ""
  let offset = 0
  let remainder: Uint8Array | undefined
  let found = false
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      const chunk = toBytes(value)
      if (!chunk) break
      const boundary = chunk.indexOf(10)
      if (boundary >= 0) {
        offset += boundary + 1
        if (offset > maxDerivedHeaderBytes) break
        text += decoder.decode(chunk.subarray(0, boundary))
        if (boundary + 1 < chunk.byteLength) remainder = chunk.subarray(boundary + 1)
        found = true
        break
      }
      offset += chunk.byteLength
      if (offset > maxDerivedHeaderBytes) break
      text += decoder.decode(chunk, { stream: true })
    }
  }
  catch (error) {
    await ignoreStreamCleanup(reader.cancel(error))
    reader.releaseLock()
    throw error
  }
  if (!found) {
    await ignoreStreamCleanup(reader.cancel())
    reader.releaseLock()
    return undefined
  }
  let finished = false
  const finish = async (cancelReason?: unknown) => {
    if (finished) return
    finished = true
    try {
      await ignoreStreamCleanup(reader.cancel(cancelReason))
    }
    finally {
      reader.releaseLock()
    }
  }
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (remainder) {
        const chunk = remainder
        remainder = undefined
        controller.enqueue(chunk)
        return
      }
      try {
        const { done, value } = await reader.read()
        if (done) {
          if (!finished) {
            finished = true
            reader.releaseLock()
          }
          controller.close()
          return
        }
        const chunk = toBytes(value)
        if (!chunk) {
          await finish()
          controller.error(new TypeError("Derived cache stream yielded a non-byte chunk."))
          return
        }
        controller.enqueue(chunk)
      }
      catch (error) {
        if (!finished) {
          finished = true
          reader.releaseLock()
        }
        throw error
      }
    },
    cancel(reason) {
      return finish(reason)
    },
  }, { highWaterMark: 0 })
  return { body, bodyOffset: offset, text }
}

/**
 * Contract: builds `node:zlib` codecs for Node.js, Bun, and Deno.
 * Default compression levels are `{ zstd: 3, br: 4, gzip: 6 }`. Every codec sets `canFlush: true`:
 * streams (`flush !== false`) coalesce bursts within a timer turn and flush when the source pauses,
 * while streams with `flush: false` stream without intermediate flushes.
 * Full buffers are reused. Partial views are copied to avoid exposing shared storage.
 */
import { createHash } from "node:crypto"
import * as zlib from "node:zlib"
import { BODY_TAG, type Codec, type CodecRegistry, type CodecStreamOptions } from "./codecs.ts"
import { DEFAULT_LEVELS } from "./defaults.ts"

const { constants } = zlib
const STREAM_BATCH_BYTES = 16 * 1024

export { DEFAULT_LEVELS }

type ZlibCompressor = zlib.Gzip | zlib.BrotliCompress | zlib.ZstdCompress
type Callback = (error: Error | null, result: Uint8Array) => void

function toOwnedBytes(chunk: Uint8Array): Uint8Array<ArrayBuffer> {
  if (chunk.byteOffset === 0 && chunk.buffer.byteLength === chunk.byteLength && chunk.buffer instanceof ArrayBuffer) {
    return new Uint8Array(chunk.buffer, 0, chunk.byteLength)
  }
  return new Uint8Array(chunk)
}

function nodeBodyTag(bytes: Uint8Array<ArrayBuffer>): string {
  return `W/"${bytes.byteLength.toString(16)}-${createHash("sha1").update(bytes).digest("base64url")}"`
}

/** Creates codecs backed by `node:zlib`, including zstd when the runtime provides it. */
export function createZlibCodecs(): CodecRegistry {
  const codecs: CodecRegistry = {
    br: codec(
      (bytes, level, done) =>
        zlib.brotliCompress(
          bytes,
          {
            params: {
              [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_TEXT,
              [constants.BROTLI_PARAM_QUALITY]: level,
              [constants.BROTLI_PARAM_SIZE_HINT]: bytes.byteLength,
            },
          },
          done,
        ),
      (level, flushChunks) => zlib.createBrotliCompress({
        chunkSize: flushChunks ? 16 * 1024 : 64 * 1024,
        params: { [constants.BROTLI_PARAM_QUALITY]: level },
      }),
      DEFAULT_LEVELS.br,
      constants.BROTLI_OPERATION_FLUSH,
    ),
    gzip: codec(
      (bytes, level, done) => zlib.gzip(bytes, { level }, done),
      (level, flushChunks) => zlib.createGzip({
        chunkSize: flushChunks ? 16 * 1024 : 64 * 1024,
        level,
      }),
      DEFAULT_LEVELS.gzip,
      constants.Z_SYNC_FLUSH,
    ),
  }
  if (typeof zlib.zstdCompress === "function" && typeof zlib.createZstdCompress === "function") {
    codecs.zstd = codec(
      (bytes, level, done) =>
        zlib.zstdCompress(bytes, { params: { [constants.ZSTD_c_compressionLevel]: level } }, done),
      (level, flushChunks) =>
        zlib.createZstdCompress({
          chunkSize: flushChunks ? 16 * 1024 : 64 * 1024,
          params: { [constants.ZSTD_c_compressionLevel]: level },
        }),
      DEFAULT_LEVELS.zstd,
      constants.ZSTD_e_flush,
    )
  }
  codecs[BODY_TAG] = nodeBodyTag
  return codecs
}

function codec(
  compress: (bytes: Uint8Array, level: number, done: Callback) => void,
  create: (level: number, flushChunks: boolean) => ZlibCompressor,
  fallback: number,
  flush: number,
): Codec {
  return {
    canFlush: true,
    encode: (bytes, level = fallback) =>
      new Promise((resolve, reject) => {
        compress(bytes, level, (error, result) =>
          error ? reject(error) : resolve(toOwnedBytes(result)))
      }),
    stream: (level = fallback, options?: CodecStreamOptions) => {
      const shouldFlush = options?.flush !== false
      const compressor = create(level, shouldFlush)
      let streamError: Error | undefined
      let ended = false
      let dirty = false
      let flushing = false
      let flushAgain = false
      let flushTimer: ReturnType<typeof setTimeout> | undefined
      let pending: Uint8Array | undefined
      let pendingBytes = 0

      const clearFlushTimer = () => {
        if (flushTimer !== undefined) {
          clearTimeout(flushTimer)
          flushTimer = undefined
        }
      }

      const drainPending = (): boolean => {
        if (!pending) return true
        const batch = pending.subarray(0, pendingBytes)
        pending = undefined
        pendingBytes = 0
        return compressor.write(batch)
      }

      const runFlush = () => {
        if (ended || streamError || (!dirty && pendingBytes === 0)) return
        if (flushing) {
          flushAgain = true
          return
        }
        drainPending()
        dirty = false
        flushing = true
        compressor.flush(flush, () => {
          flushing = false
          if (ended || streamError) return
          if (flushAgain && (dirty || pendingBytes > 0)) {
            flushAgain = false
            runFlush()
          }
        })
      }

      const scheduleFlush = () => {
        dirty = true
        if (flushTimer === undefined) {
          flushTimer = setTimeout(() => {
            flushTimer = undefined
            runFlush()
          }, 0)
        }
      }

      const wait = (run: (done: () => void) => void) =>
        new Promise<void>((resolve, reject) => {
          if (streamError) {
            reject(streamError)
            return
          }
          const onError = (error: Error) => {
            compressor.off("close", onClose)
            reject(error)
          }
          const onClose = () => {
            compressor.off("error", onError)
            resolve()
          }
          compressor.once("error", onError)
          compressor.once("close", onClose)
          run(() => {
            compressor.off("error", onError)
            compressor.off("close", onClose)
            resolve()
          })
        })

      return new TransformStream({
        start(controller) {
          compressor.on("data", (chunk: Uint8Array) => {
            const bytes = toOwnedBytes(chunk)
            try {
              controller.enqueue(bytes)
            }
            catch (error) {
              compressor.destroy()
              controller.error(error)
            }
          })
          compressor.on("error", (error: Error) => {
            streamError = error
            ended = true
            pending = undefined
            pendingBytes = 0
            clearFlushTimer()
            controller.error(error)
          })
        },
        transform(chunk) {
          if (streamError) throw streamError
          if (chunk.byteLength === 0) return
          if (shouldFlush) scheduleFlush()
          if (chunk.byteLength >= STREAM_BATCH_BYTES) {
            drainPending()
            return wait(done => compressor.write(chunk, done))
          }
          pending ??= new Uint8Array(STREAM_BATCH_BYTES)
          const count = Math.min(chunk.byteLength, STREAM_BATCH_BYTES - pendingBytes)
          pending.set(chunk.subarray(0, count), pendingBytes)
          pendingBytes += count
          if (pendingBytes < STREAM_BATCH_BYTES) return
          const ok = drainPending()
          if (count < chunk.byteLength) {
            pending = new Uint8Array(STREAM_BATCH_BYTES)
            pending.set(chunk.subarray(count))
            pendingBytes = chunk.byteLength - count
          }
          if (ok) return
          return wait(done => compressor.once("drain", done))
        },
        flush() {
          ended = true
          clearFlushTimer()
          if (streamError) throw streamError
          drainPending()
          return wait((done) => {
            compressor.once("end", done)
            compressor.end()
          })
        },
        cancel() {
          ended = true
          pending = undefined
          pendingBytes = 0
          clearFlushTimer()
          compressor.destroy()
        },
      })
    },
  }
}

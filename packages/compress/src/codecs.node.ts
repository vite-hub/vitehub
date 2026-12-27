/**
 * Contract: builds `node:zlib` codecs for Node.js, Bun, and Deno.
 * Default compression levels are `{ zstd: 3, br: 4, gzip: 6 }`. Every codec sets `canFlush: true`
 * and flushes after every transformed chunk by default (or when `options.flush !== false`) so live
 * streaming bodies reach the client immediately; buffered oversized streams pass `{ flush: false }`
 * for full-block throughput and compression ratio. Unslabbed `Buffer` outputs are wrapped zero-copy
 * into owned `Uint8Array` views while slabbed slices are copied out of Node's shared `Buffer` slab.
 */
import * as zlib from "node:zlib"
import type { Codec, CodecRegistry, CodecStreamOptions } from "./codecs.ts"
import { DEFAULT_LEVELS } from "./defaults.ts"

const { constants } = zlib

export { DEFAULT_LEVELS }

type ZlibCompressor = zlib.Gzip | zlib.BrotliCompress | zlib.ZstdCompress
type Callback = (error: Error | null, result: Uint8Array) => void

function toOwnedBytes(chunk: Uint8Array): Uint8Array<ArrayBuffer> {
  if (chunk.byteOffset === 0 && chunk.buffer.byteLength === chunk.byteLength && chunk.buffer instanceof ArrayBuffer) {
    return new Uint8Array(chunk.buffer, 0, chunk.byteLength)
  }
  return new Uint8Array(chunk)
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
      const flushChunks = options?.flush !== false
      const compressor = create(level, flushChunks)
      const wait = (run: (done: () => void) => void) =>
        new Promise<void>((resolve, reject) => {
          if (compressor.errored) {
            reject(compressor.errored)
            return
          }
          const onError = (error: Error) => reject(error)
          compressor.once("error", onError)
          run(() => {
            compressor.off("error", onError)
            resolve()
          })
        })
      return new TransformStream({
        start(controller) {
          compressor.on("data", (chunk: Uint8Array) => controller.enqueue(toOwnedBytes(chunk)))
          compressor.on("error", error => controller.error(error))
        },
        transform: chunk => flushChunks
          ? wait((done) => {
              compressor.write(chunk)
              compressor.flush(flush, done)
            })
          : compressor.write(chunk)
            ? undefined
            : wait((done) => {
                compressor.once("drain", done)
              }),
        flush: () => wait((done) => {
          compressor.once("end", done)
          compressor.end()
        }),
        cancel: () => {
          compressor.destroy()
        },
      })
    },
  }
}

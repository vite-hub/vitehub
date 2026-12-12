import * as zlib from "node:zlib"
import * as fc from "fast-check"
import { describe, expect, it } from "vitest"

import { deflateRaw, inflateRaw } from "../src/deflate-raw.ts"

function createRng(initialSeed: number): () => number {
  let seed = initialSeed >>> 0
  return () => {
    seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0
    return seed / 0x1_0000_0000
  }
}

function randomBytes(length: number, seed: number): Uint8Array {
  const next = createRng(seed)
  const bytes = new Uint8Array(length)
  for (let index = 0; index < length; index++) {
    bytes[index] = Math.floor(next() * 256)
  }
  return bytes
}

function fibonacciSkewedBytes(): Uint8Array {
  const counts: number[] = []
  let previous = 1
  let current = 1
  for (let symbol = 0; symbol < 24; symbol++) {
    counts.push(previous)
    const next = previous + current
    previous = current
    current = next
  }
  const total = counts.reduce((sum, count) => sum + count, 0)
  const output = new Uint8Array(total)
  let offset = 0
  for (let symbol = 0; symbol < counts.length; symbol++) {
    const count = counts[symbol]!
    output.fill(symbol, offset, offset + count)
    offset += count
  }
  return output
}

function packBits(pairs: ReadonlyArray<readonly [number, number]>): Uint8Array {
  const bytes: number[] = []
  let buffer = 0
  let count = 0
  for (const [value, width] of pairs) {
    buffer |= value << count
    count += width
    while (count >= 8) {
      bytes.push(buffer & 255)
      buffer >>>= 8
      count -= 8
    }
  }
  if (count > 0) bytes.push(buffer & 255)
  return Uint8Array.from(bytes)
}

async function webDeflateRaw(input: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
  const stream = new Blob([input]).stream().pipeThrough(new CompressionStream("deflate-raw"))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

async function webInflateRaw(input: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
  const stream = new Blob([input]).stream().pipeThrough(new DecompressionStream("deflate-raw"))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

function toArrayBufferView(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(new ArrayBuffer(bytes.byteLength))
  copy.set(bytes)
  return copy
}

describe("raw RFC 1951 DEFLATE/INFLATE codec", () => {
  it("handles empty, 1-byte, multi-block stored, RLE, and length-limited inputs", () => {
    const cases: Uint8Array[] = [
      new Uint8Array(0),
      new Uint8Array([42]),
      randomBytes(65_535, 101),
      randomBytes(65_536, 102),
      randomBytes(140_000, 103),
      new Uint8Array(300 * 1024).fill(0x61),
      fibonacciSkewedBytes(),
    ]

    for (const sample of cases) {
      const compressed = deflateRaw(sample)
      const fromZlib = zlib.inflateRawSync(compressed)
      expect(Buffer.compare(fromZlib, sample)).toBe(0)

      const fromOurs = inflateRaw(compressed, sample.byteLength)
      expect(fromOurs).toBeDefined()
      expect(Buffer.compare(fromOurs!, sample)).toBe(0)

      if (sample.byteLength > 0) {
        expect(inflateRaw(compressed, sample.byteLength - 1)).toBeUndefined()
      }
    }
  })

  it("rejects invalid maxBytes values", () => {
    const compressed = deflateRaw(new Uint8Array([1, 2, 3]))
    expect(inflateRaw(compressed, -1)).toBeUndefined()
    expect(inflateRaw(compressed, Number.NaN)).toBeUndefined()
    expect(inflateRaw(compressed, Number.POSITIVE_INFINITY)).toBeUndefined()
    expect(inflateRaw(compressed, Number.NEGATIVE_INFINITY)).toBeUndefined()
    expect(inflateRaw(compressed, 0)).toBeUndefined()
    expect(inflateRaw(deflateRaw(new Uint8Array(0)), 0)).toEqual(new Uint8Array(0))
  })

  it("interoperates bidirectionally with node:zlib across levels and strategies", () => {
    const encoder = new TextEncoder()
    const samples: Uint8Array[] = [
      new Uint8Array(0),
      new Uint8Array([0]),
      encoder.encode(JSON.stringify({ page: 3, filters: ["alpha", "beta", "gamma"], nested: { ok: true } })),
      encoder.encode("repeated pattern 0123456789 ".repeat(400)),
      randomBytes(8_000, 202),
      new Uint8Array(40_000).fill(7),
    ]
    const levels = [0, 1, 6, 9] as const
    const strategies = [
      zlib.constants.Z_DEFAULT_STRATEGY,
      zlib.constants.Z_FILTERED,
      zlib.constants.Z_HUFFMAN_ONLY,
      zlib.constants.Z_FIXED,
    ] as const

    for (const sample of samples) {
      const ours = deflateRaw(sample)
      expect(Buffer.compare(zlib.inflateRawSync(ours), sample)).toBe(0)

      for (const level of levels) {
        for (const strategy of strategies) {
          const fromZlib = zlib.deflateRawSync(sample, { level, strategy })
          const inflated = inflateRaw(fromZlib, sample.byteLength)
          expect(inflated, `level=${level} strategy=${strategy} len=${sample.byteLength}`).toBeDefined()
          expect(Buffer.compare(inflated!, sample)).toBe(0)
        }
      }
    }
  })

  it("interoperates bidirectionally with CompressionStream and DecompressionStream", async () => {
    const samples = [
      new Uint8Array(0),
      new TextEncoder().encode("web streams deflate-raw interop ".repeat(120)),
      randomBytes(4_096, 303),
    ]

    for (const sample of samples) {
      const ours = deflateRaw(sample)
      const webDecoded = await webInflateRaw(toArrayBufferView(ours))
      expect(Buffer.compare(webDecoded, sample)).toBe(0)

      const webEncoded = await webDeflateRaw(toArrayBufferView(sample))
      const ourDecoded = inflateRaw(webEncoded, sample.byteLength)
      expect(ourDecoded).toBeDefined()
      expect(Buffer.compare(ourDecoded!, sample)).toBe(0)
    }
  })

  it("rejects malformed RFC 1951 streams and handles empty dynamic distance tables", () => {
    const invalidBlockType = Uint8Array.from([0x07])
    const invalidStoredNlen = Uint8Array.from([0x01, 0x02, 0x00, 0x00, 0x00, 0x41, 0x42])
    const truncatedStored = Uint8Array.from([0x01, 0x04, 0x00, 0xfb, 0xff, 0x41, 0x42])
    const distancePastStart = packBits([[1, 1], [1, 2], [0, 7], [0, 5], [0, 7]])
    const incompleteCodeLengths = packBits([[1, 1], [2, 2], [0, 5], [0, 5], [0, 4], [2, 3], [0, 3], [0, 3], [0, 3]])
    const oversubscribedCodeLengths = packBits([[1, 1], [2, 2], [0, 5], [0, 5], [0, 4], [1, 3], [1, 3], [1, 3], [0, 3]])

    const validDynamicHeader = (distLen: number, missingEob: boolean, emitMatch: boolean): Uint8Array => {
      const cl = new Uint8Array(18)
      cl[2] = 1
      cl[3] = 2
      cl[17] = 2
      const pairs: Array<[number, number]> = [[1, 1], [2, 2], [0, 5], [0, 5], [14, 4]]
      for (const length of cl) pairs.push([length, 3])
      pairs.push([0, 1], [127, 7], [0, 1], [107, 7])
      pairs.push([missingEob ? 1 : 3, 2])
      pairs.push([distLen === 0 ? 1 : 3, 2])
      pairs.push([emitMatch ? 1 : 0, 1])
      return packBits(pairs)
    }

    const literalOnlyEmptyDist = validDynamicHeader(0, false, false)
    const missingEobStream = validDynamicHeader(0, true, false)
    const unusedSingleCode = validDynamicHeader(0, false, true)
    const validWithTrailing = Uint8Array.from([...deflateRaw(new TextEncoder().encode("hello")), 0x00])

    expect(inflateRaw(literalOnlyEmptyDist, 16)).toEqual(new Uint8Array(0))
    expect(zlib.inflateRawSync(literalOnlyEmptyDist).byteLength).toBe(0)

    for (const invalid of [
      new Uint8Array(0),
      invalidBlockType,
      invalidStoredNlen,
      truncatedStored,
      distancePastStart,
      incompleteCodeLengths,
      oversubscribedCodeLengths,
      missingEobStream,
      unusedSingleCode,
      validWithTrailing,
    ]) {
      expect(inflateRaw(invalid, 1024)).toBeUndefined()
    }
  })

  it("satisfies round-trip and zlib interop properties via fast-check", () => {
    fc.assert(
      fc.property(fc.uint8Array({ minLength: 0, maxLength: 4096 }), (sample) => {
        const compressed = deflateRaw(sample)
        const roundTripped = inflateRaw(compressed, sample.byteLength)
        expect(roundTripped).toBeDefined()
        expect(Buffer.compare(roundTripped!, sample)).toBe(0)
        expect(Buffer.compare(zlib.inflateRawSync(compressed), sample)).toBe(0)

        const fromZlib = zlib.deflateRawSync(sample)
        const inflatedZlib = inflateRaw(fromZlib, sample.byteLength)
        expect(inflatedZlib).toBeDefined()
        expect(Buffer.compare(inflatedZlib!, sample)).toBe(0)
      }),
      { numRuns: 150 },
    )
  })

  it("agrees with node:zlib across 6,000 seeded malformed and mutated streams", () => {
    const next = createRng(987_654_321)
    const maxOutput = 1 << 20
    const encoder = new TextEncoder()
    const seedPayloads = [
      new Uint8Array(0),
      encoder.encode("hello world"),
      encoder.encode("abc ".repeat(60)),
      randomBytes(200, 77),
      new Uint8Array(300).fill(9),
    ]
    const seedCompressed = [
      ...seedPayloads.map(payload => deflateRaw(payload)),
      ...seedPayloads.map(payload => zlib.deflateRawSync(payload, { level: 9 })),
      ...seedPayloads.map(payload => zlib.deflateRawSync(payload, { level: 1, strategy: zlib.constants.Z_FIXED })),
    ]

    let trailingRejected = 0
    for (let index = 0; index < 6_000; index++) {
      let candidate: Uint8Array
      if (index % 4 === 0) {
        const length = 1 + Math.floor(next() * 48)
        candidate = new Uint8Array(length)
        for (let offset = 0; offset < length; offset++) candidate[offset] = Math.floor(next() * 256)
      }
      else {
        const base = seedCompressed[Math.floor(next() * seedCompressed.length)]!
        candidate = Uint8Array.from(base)
        const mutations = 1 + Math.floor(next() * 3)
        for (let step = 0; step < mutations; step++) {
          const action = next()
          if (action < 0.6 && candidate.length > 0) {
            const offset = Math.floor(next() * candidate.length)
            candidate[offset] = candidate[offset]! ^ (1 << Math.floor(next() * 8))
          }
          else if (action < 0.8 && candidate.length > 0) {
            candidate = candidate.subarray(0, Math.floor(next() * candidate.length))
          }
          else {
            candidate = Uint8Array.from([...candidate, Math.floor(next() * 256)])
          }
        }
      }

      let zlibOutput: Buffer | undefined
      try {
        zlibOutput = zlib.inflateRawSync(candidate, { maxOutputLength: maxOutput })
      }
      catch {
        zlibOutput = undefined
      }

      const ours = inflateRaw(candidate, maxOutput)
      if (!zlibOutput) {
        expect(ours).toBeUndefined()
      }
      else if (ours) {
        expect(Buffer.compare(ours, zlibOutput)).toBe(0)
        expect(() => zlib.inflateRawSync(candidate.subarray(0, candidate.length - 1), { maxOutputLength: maxOutput })).toThrow()
      }
      else {
        const prefix = candidate.subarray(0, candidate.length - 1)
        const prefixOutput = zlib.inflateRawSync(prefix, { maxOutputLength: maxOutput })
        expect(Buffer.compare(prefixOutput, zlibOutput)).toBe(0)
        trailingRejected++
      }
    }

    expect(trailingRejected).toBeGreaterThan(0)
  })

  it("rejects a 64 MiB decompression bomb under 100ms at the 1 MiB cap", () => {
    const bomb = zlib.deflateRawSync(new Uint8Array(64 * 1024 * 1024), { level: 9 })
    const started = performance.now()
    const result = inflateRaw(bomb, 1_048_576)
    const elapsedMs = performance.now() - started

    expect(result).toBeUndefined()
    expect(elapsedMs).toBeLessThan(100)
  })
})

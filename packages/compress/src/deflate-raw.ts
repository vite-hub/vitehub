/**
 * Contract: synchronous clean-room RFC 1951 raw DEFLATE encoder and bounded-memory INFLATE decoder.
 * Inflates raw RFC 1951 DEFLATE bytes up to `maxBytes` and returns `undefined` on malformed,
 * truncated, trailing, or over-cap input. Uses zero Node builtins and zero Buffer.
 */
export function inflateRaw(input: Uint8Array, maxBytes: number): Uint8Array | undefined {
  if (!Number.isFinite(maxBytes) || maxBytes < 0) return undefined
  const cap = Math.floor(maxBytes)
  const inputLength = input.length
  let position = 0
  let bitBuffer = 0
  let bitCount = 0
  let failed = false
  let output = new Uint8Array(Math.min(cap, Math.max(64, inputLength * 3)))
  let written = 0

  function bits(count: number): number {
    if (count === 0) return 0
    while (bitCount < count) {
      if (position >= inputLength) {
        failed = true
        return 0
      }
      bitBuffer |= input[position++]! << bitCount
      bitCount += 8
    }
    const value = bitBuffer & ((1 << count) - 1)
    bitBuffer >>>= count
    bitCount -= count
    return value
  }

  function decodeSlow(table: DecodeTable): number {
    if (table.maxLength <= FAST_BITS) {
      failed = true
      return 0
    }
    let code = 0
    let first = 0
    let index = 0
    for (let length = 1; length < 16; length++) {
      code |= bits(1)
      const count = table.count[length]!
      if (code - count < first) return table.symbol[index + (code - first)]!
      index += count
      first = (first + count) << 1
      code <<= 1
    }
    failed = true
    return 0
  }

  function decode(table: DecodeTable): number {
    if (bitCount < 15) {
      while (bitCount <= 22 && position < inputLength) {
        bitBuffer |= input[position++]! << bitCount
        bitCount += 8
      }
    }
    const entry = table.fast[bitBuffer & FAST_MASK]!
    if (entry !== 0) {
      const length = entry & 15
      if (length <= bitCount) {
        bitBuffer >>>= length
        bitCount -= length
        return entry >>> 4
      }
      failed = true
      return 0
    }
    return decodeSlow(table)
  }

  function reserve(extra: number): boolean {
    const needed = written + extra
    if (needed > cap) return false
    if (needed > output.length) {
      const grown = new Uint8Array(Math.min(cap, Math.max(needed, output.length * 2)))
      grown.set(output.subarray(0, written))
      output = grown
    }
    return true
  }

  for (let final = 0; final === 0;) {
    final = bits(1)
    const type = bits(2)
    if (failed || type === 3) return undefined

    if (type === 0) {
      position -= bitCount >>> 3
      bitBuffer = 0
      bitCount = 0
      if (position + 4 > input.length) return undefined
      const length = input[position]! | (input[position + 1]! << 8)
      if ((length ^ 0xFFFF) !== (input[position + 2]! | (input[position + 3]! << 8))) return undefined
      position += 4
      if (position + length > input.length || !reserve(length)) return undefined
      output.set(input.subarray(position, position + length), written)
      position += length
      written += length
      continue
    }

    let literalTable: DecodeTable | undefined
    let distTable: DecodeTable | undefined
    if (type === 1) {
      fixedTables ??= [
        decodeTable(FIXED_LITERAL_LENGTHS, 0, 288, false, false)!,
        decodeTable(new Uint8Array(32).fill(5), 0, 32, false, false)!,
      ]
      literalTable = fixedTables[0]
      distTable = fixedTables[1]
    }
    else {
      const literalCount = bits(5) + 257
      const distCount = bits(5) + 1
      const codeLengthCount = bits(4) + 4
      if (failed || literalCount > 286 || distCount > 30) return undefined
      const lengths = new Uint8Array(320)
      for (let index = 0; index < codeLengthCount; index++) lengths[CODE_LENGTH_ORDER[index]!] = bits(3)
      if (failed) return undefined
      const codeLengthTable = decodeTable(lengths, 0, 19, false, false)
      if (!codeLengthTable) return undefined
      lengths.fill(0)
      const total = literalCount + distCount
      for (let index = 0; index < total;) {
        const symbol = decode(codeLengthTable)
        if (failed) return undefined
        if (symbol < 16) {
          lengths[index++] = symbol
          continue
        }
        let previous = 0
        let repeat: number
        if (symbol === 16) {
          if (index === 0) return undefined
          previous = lengths[index - 1]!
          repeat = 3 + bits(2)
        }
        else {
          repeat = symbol === 17 ? 3 + bits(3) : 11 + bits(7)
        }
        if (failed || index + repeat > total) return undefined
        while (repeat-- > 0) lengths[index++] = previous
      }
      if (lengths[256] === 0) return undefined
      literalTable = decodeTable(lengths, 0, literalCount, false, true)
      distTable = decodeTable(lengths, literalCount, total, true, true)
      if (!literalTable || !distTable) return undefined
    }

    const litFast = literalTable.fast
    const distFast = distTable.fast
    const hasDist = distTable.symbol.length > 0
    for (;;) {
      if (bitCount < 15) {
        while (bitCount <= 22 && position < inputLength) {
          bitBuffer |= input[position++]! << bitCount
          bitCount += 8
        }
      }
      const litEntry = litFast[bitBuffer & FAST_MASK]!
      let symbol: number
      if (litEntry !== 0) {
        const len = litEntry & 15
        if (len > bitCount) return undefined
        bitBuffer >>>= len
        bitCount -= len
        symbol = litEntry >>> 4
      }
      else {
        symbol = decodeSlow(literalTable)
        if (failed) return undefined
      }
      if (symbol < 256) {
        if (written >= output.length && !reserve(1)) return undefined
        output[written++] = symbol
        continue
      }
      if (symbol === 256) break
      symbol -= 257
      if (symbol >= 29) return undefined
      let length = LENGTH_BASE[symbol]!
      const lengthExtra = LENGTH_EXTRA[symbol]!
      if (lengthExtra > 0) {
        if (bitCount < lengthExtra) {
          while (bitCount <= 22 && position < inputLength) {
            bitBuffer |= input[position++]! << bitCount
            bitCount += 8
          }
          if (bitCount < lengthExtra) return undefined
        }
        length += bitBuffer & ((1 << lengthExtra) - 1)
        bitBuffer >>>= lengthExtra
        bitCount -= lengthExtra
      }
      if (!hasDist) return undefined
      if (bitCount < 15) {
        while (bitCount <= 22 && position < inputLength) {
          bitBuffer |= input[position++]! << bitCount
          bitCount += 8
        }
      }
      const distEntry = distFast[bitBuffer & FAST_MASK]!
      let distSymbol: number
      if (distEntry !== 0) {
        const len = distEntry & 15
        if (len > bitCount) return undefined
        bitBuffer >>>= len
        bitCount -= len
        distSymbol = distEntry >>> 4
      }
      else {
        distSymbol = decodeSlow(distTable)
        if (failed) return undefined
      }
      if (distSymbol >= 30) return undefined
      let distance = DIST_BASE[distSymbol]!
      const distExtra = DIST_EXTRA[distSymbol]!
      if (distExtra > 0) {
        if (bitCount < distExtra) {
          while (bitCount <= 22 && position < inputLength) {
            bitBuffer |= input[position++]! << bitCount
            bitCount += 8
          }
          if (bitCount < distExtra) return undefined
        }
        distance += bitBuffer & ((1 << distExtra) - 1)
        bitBuffer >>>= distExtra
        bitCount -= distExtra
      }
      if (distance > written || (written + length > output.length && !reserve(length))) return undefined
      if (distance >= length) {
        output.copyWithin(written, written - distance, written - distance + length)
        written += length
      }
      else if (distance === 1) {
        output.fill(output[written - 1]!, written, written + length)
        written += length
      }
      else {
        for (let end = written + length; written < end; written++) output[written] = output[written - distance]!
      }
    }
  }

  position -= bitCount >>> 3
  if (position !== input.length) return undefined
  return output.subarray(0, written)
}

const WINDOW = 32_768
const MAX_MATCH = 258
const MAX_CHAIN = 128
const HASH_BITS = 15
const MATCH_FLAG = 0x4000_0000
const CODE_LENGTH_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15]

const LENGTH_BASE = new Uint16Array(29)
const LENGTH_EXTRA = new Uint8Array(29)
const DIST_BASE = new Uint16Array(30)
const DIST_EXTRA = new Uint8Array(30)
for (let index = 0, base = 3; index < 28; index++) {
  LENGTH_BASE[index] = base
  LENGTH_EXTRA[index] = index < 8 ? 0 : (index - 4) >> 2
  base += 1 << LENGTH_EXTRA[index]!
}
LENGTH_BASE[28] = MAX_MATCH
for (let index = 0, base = 1; index < 30; index++) {
  DIST_BASE[index] = base
  DIST_EXTRA[index] = index < 4 ? 0 : (index - 2) >> 1
  base += 1 << DIST_EXTRA[index]!
}

const FIXED_LITERAL_LENGTHS = new Uint8Array(288)
FIXED_LITERAL_LENGTHS.fill(8, 0, 144).fill(9, 144, 256).fill(7, 256, 280).fill(8, 280)
const FIXED_DIST_LENGTHS = new Uint8Array(30).fill(5)

const FAST_BITS = 9
const FAST_SIZE = 1 << FAST_BITS
const FAST_MASK = FAST_SIZE - 1

interface DecodeTable {
  count: Uint16Array
  fast: Uint16Array
  maxLength: number
  symbol: Uint16Array
}

function decodeTable(
  lengths: Uint8Array,
  start: number,
  end: number,
  allowEmpty: boolean,
  allowSingle: boolean,
): DecodeTable | undefined {
  const count = new Uint16Array(16)
  for (let index = start; index < end; index++) count[lengths[index]!]!++
  const used = end - start - count[0]!
  if (used === 0) return allowEmpty ? { count, fast: new Uint16Array(FAST_SIZE), maxLength: 0, symbol: new Uint16Array(0) } : undefined
  let left = 1
  let maxLength = 0
  for (let length = 1; length < 16; length++) {
    const cnt = count[length]!
    if (cnt > 0) maxLength = length
    left = (left << 1) - cnt
    if (left < 0) return undefined
  }
  if (left > 0 && !(allowSingle && used === 1 && count[1] === 1)) return undefined
  const offsets = new Uint16Array(16)
  for (let length = 1; length < 15; length++) offsets[length + 1] = offsets[length]! + count[length]!
  const symbol = new Uint16Array(used)
  for (let index = start; index < end; index++) {
    const length = lengths[index]!
    if (length !== 0) symbol[offsets[length]!++] = index - start
  }
  const fast = new Uint16Array(FAST_SIZE)
  const fastLimit = Math.min(maxLength, FAST_BITS)
  for (let length = 1, code = 0, symIndex = 0; length <= fastLimit; length++) {
    const cnt = count[length]!
    const step = 1 << length
    for (let i = 0; i < cnt; i++) {
      let reversed = 0
      let bitsCode = code
      for (let bit = 0; bit < length; bit++, bitsCode >>>= 1) reversed = (reversed << 1) | (bitsCode & 1)
      const entry = (symbol[symIndex++]! << 4) | length
      for (let slot = reversed; slot < FAST_SIZE; slot += step) fast[slot] = entry
      code++
    }
    code <<= 1
  }
  return { count, fast, maxLength, symbol }
}

let fixedTables: [DecodeTable, DecodeTable] | undefined

function lengthSymbol(length: number): number {
  const value = length - 3
  if (value < 8) return value
  if (value === 255) return 28
  const high = 31 - Math.clz32(value)
  return (high << 2) - 4 + ((value >> (high - 2)) & 3)
}

function distSymbol(distance: number): number {
  const value = distance - 1
  if (value < 4) return value
  const high = 31 - Math.clz32(value)
  return (high << 1) + ((value >> (high - 1)) & 1)
}

function tokenize(data: Uint8Array): Uint32Array {
  const size = data.length
  const tokens = new Uint32Array(size)
  const head = new Int32Array(1 << HASH_BITS).fill(-1)
  const previous = new Int32Array(Math.min(size, WINDOW))
  const mask = WINDOW - 1
  let tokenCount = 0

  function insert(at: number): void {
    if (at + 2 >= size) return
    const hash = Math.imul((data[at]! << 16) | (data[at + 1]! << 8) | data[at + 2]!, 0x9E37_79B1) >>> (32 - HASH_BITS)
    previous[at & mask] = head[hash]!
    head[hash] = at
  }

  function longest(at: number): number {
    if (at + 2 >= size) return 0
    const hash = Math.imul((data[at]! << 16) | (data[at + 1]! << 8) | data[at + 2]!, 0x9E37_79B1) >>> (32 - HASH_BITS)
    const limit = Math.min(MAX_MATCH, size - at)
    let best = 2
    let bestDistance = 0
    let candidate = head[hash]!
    for (let chain = MAX_CHAIN; candidate >= 0 && at - candidate <= WINDOW && chain > 0; chain--) {
      if (data[candidate + best] === data[at + best]) {
        let length = 0
        while (length < limit && data[candidate + length] === data[at + length]) length++
        if (length > best) {
          best = length
          bestDistance = at - candidate
          if (length === limit) break
        }
      }
      candidate = previous[candidate & mask]!
    }
    if (best < 3 || (best === 3 && bestDistance > 4096)) return 0
    return (best << 16) | (bestDistance - 1)
  }

  let at = 0
  let match = longest(0)
  while (at < size) {
    insert(at)
    const length = match >>> 16
    if (length === 0) {
      tokens[tokenCount++] = data[at++]!
      match = longest(at)
      continue
    }
    const next = length < 32 ? longest(at + 1) : 0
    if ((next >>> 16) > length) {
      tokens[tokenCount++] = data[at++]!
      match = next
      continue
    }
    tokens[tokenCount++] = MATCH_FLAG | match
    for (let end = at + length, index = at + 1; index < end; index++) insert(index)
    at += length
    match = longest(at)
  }
  return tokens.subarray(0, tokenCount)
}

function codeLengths(frequencies: Uint32Array, limit: number): Uint8Array {
  const lengths = new Uint8Array(frequencies.length)
  const weights = Array.from(frequencies)
  for (let symbol = 0, used = weights.filter(Boolean).length; used < 2; symbol++) {
    if (weights[symbol] === 0) {
      weights[symbol] = 1
      used++
    }
  }
  for (;;) {
    const leaves: number[] = []
    for (let symbol = 0; symbol < weights.length; symbol++) if (weights[symbol]! > 0) leaves.push(symbol)
    leaves.sort((a, b) => weights[a]! - weights[b]! || a - b)
    const leafCount = leaves.length
    const nodeCount = leafCount * 2 - 1
    const weight = new Float64Array(nodeCount)
    const parent = new Int32Array(nodeCount)
    for (let index = 0; index < leafCount; index++) weight[index] = weights[leaves[index]!]!
    let leaf = 0
    let internal = leafCount
    for (let next = leafCount; next < nodeCount; next++) {
      let sum = 0
      for (let pick = 0; pick < 2; pick++) {
        const node = leaf < leafCount && (internal >= next || weight[leaf]! <= weight[internal]!) ? leaf++ : internal++
        sum += weight[node]!
        parent[node] = next
      }
      weight[next] = sum
    }
    const depth = new Uint16Array(nodeCount)
    for (let node = nodeCount - 2; node >= 0; node--) depth[node] = depth[parent[node]!]! + 1
    if (depth[0]! <= limit) {
      for (let index = 0; index < leafCount; index++) lengths[leaves[index]!] = depth[index]!
      return lengths
    }
    for (let symbol = 0; symbol < weights.length; symbol++) weights[symbol] = Math.ceil(weights[symbol]! / 2)
  }
}

function canonicalCodes(lengths: Uint8Array): Uint16Array {
  const count = new Uint16Array(16)
  for (const length of lengths) count[length]!++
  count[0] = 0
  const next = new Uint16Array(16)
  for (let length = 1, code = 0; length < 16; length++) {
    code = (code + count[length - 1]!) << 1
    next[length] = code
  }
  const codes = new Uint16Array(lengths.length)
  for (let symbol = 0; symbol < lengths.length; symbol++) {
    const length = lengths[symbol]!
    if (length === 0) continue
    let code = next[length]!++
    let reversed = 0
    for (let bit = 0; bit < length; bit++, code >>= 1) reversed = (reversed << 1) | (code & 1)
    codes[symbol] = reversed
  }
  return codes
}

/** Compresses bytes into raw RFC 1951 DEFLATE using the smallest of dynamic-Huffman, fixed-Huffman, or stored blocks. */
export function deflateRaw(input: Uint8Array): Uint8Array {
  const tokens = tokenize(input)
  const literalFrequencies = new Uint32Array(286)
  const distFrequencies = new Uint32Array(30)
  literalFrequencies[256] = 1
  let extraBits = 0
  for (const token of tokens) {
    if (token < MATCH_FLAG) {
      literalFrequencies[token]!++
      continue
    }
    const lengthIndex = lengthSymbol((token >>> 16) & 0x1FF)
    const distIndex = distSymbol((token & 0xFFFF) + 1)
    literalFrequencies[257 + lengthIndex]!++
    distFrequencies[distIndex]!++
    extraBits += LENGTH_EXTRA[lengthIndex]! + DIST_EXTRA[distIndex]!
  }

  const cost = (literal: Uint8Array, dist: Uint8Array): number => {
    let total = extraBits
    for (let symbol = 0; symbol < 286; symbol++) total += literalFrequencies[symbol]! * literal[symbol]!
    for (let symbol = 0; symbol < 30; symbol++) total += distFrequencies[symbol]! * dist[symbol]!
    return total
  }

  let literalLengths: Uint8Array = FIXED_LITERAL_LENGTHS
  let distLengths: Uint8Array = FIXED_DIST_LENGTHS
  let bodyBits = cost(literalLengths, distLengths)
  let header: number[] | undefined

  const dynamicLiteral = codeLengths(literalFrequencies, 15)
  const dynamicDist = codeLengths(distFrequencies, 15)
  let literalCount = 286
  while (literalCount > 257 && dynamicLiteral[literalCount - 1] === 0) literalCount--
  let distCount = 30
  while (distCount > 1 && dynamicDist[distCount - 1] === 0) distCount--
  const sequence = [...dynamicLiteral.subarray(0, literalCount), ...dynamicDist.subarray(0, distCount)]
  const runs: number[] = []
  const runFrequencies = new Uint32Array(19)
  for (let index = 0; index < sequence.length;) {
    const value = sequence[index]!
    let run = 1
    while (index + run < sequence.length && sequence[index + run] === value) run++
    index += run
    if (value !== 0) {
      runs.push(value, 0)
      runFrequencies[value]!++
      run--
    }
    while (run > 0) {
      if (run < 3) {
        runs.push(value, 0)
        runFrequencies[value]!++
        run--
        continue
      }
      const symbol = value !== 0 ? 16 : run < 11 ? 17 : 18
      const base = symbol === 18 ? 11 : 3
      const take = Math.min(run, symbol === 16 ? 6 : symbol === 17 ? 10 : 138)
      runs.push(symbol, take - base)
      runFrequencies[symbol]!++
      run -= take
    }
  }
  const runLengths = codeLengths(runFrequencies, 7)
  let runCount = 19
  while (runCount > 4 && runLengths[CODE_LENGTH_ORDER[runCount - 1]!] === 0) runCount--
  let headerBits = 14 + runCount * 3
  for (let index = 0; index < runs.length; index += 2) {
    const symbol = runs[index]!
    headerBits += runLengths[symbol]! + (symbol === 16 ? 2 : symbol === 17 ? 3 : symbol === 18 ? 7 : 0)
  }
  const dynamicBits = headerBits + cost(dynamicLiteral, dynamicDist)
  if (dynamicBits < bodyBits) {
    bodyBits = dynamicBits
    literalLengths = dynamicLiteral
    distLengths = dynamicDist
    const runCodes = canonicalCodes(runLengths)
    header = [literalCount - 257, 5, distCount - 1, 5, runCount - 4, 4]
    for (let index = 0; index < runCount; index++) header.push(runLengths[CODE_LENGTH_ORDER[index]!]!, 3)
    for (let index = 0; index < runs.length; index += 2) {
      const symbol = runs[index]!
      header.push(runCodes[symbol]!, runLengths[symbol]!)
      if (symbol >= 16) header.push(runs[index + 1]!, symbol === 16 ? 2 : symbol === 17 ? 3 : 7)
    }
  }

  const compressedBytes = Math.ceil((3 + bodyBits) / 8)
  const storedBlocks = Math.max(1, Math.ceil(input.length / 0xFFFF))
  if (input.length + storedBlocks * 5 <= compressedBytes) {
    const stored = new Uint8Array(input.length + storedBlocks * 5)
    for (let block = 0, read = 0, write = 0; block < storedBlocks; block++) {
      const length = Math.min(0xFFFF, input.length - read)
      stored[write] = block === storedBlocks - 1 ? 1 : 0
      stored[write + 1] = length & 255
      stored[write + 2] = length >> 8
      stored[write + 3] = ~length & 255
      stored[write + 4] = (~length >> 8) & 255
      stored.set(input.subarray(read, read + length), write + 5)
      read += length
      write += length + 5
    }
    return stored
  }

  const output = new Uint8Array(compressedBytes)
  let position = 0
  let bitBuffer = 0
  let bitCount = 0
  const put = (value: number, count: number): void => {
    bitBuffer |= value << bitCount
    bitCount += count
    while (bitCount >= 8) {
      output[position++] = bitBuffer & 255
      bitBuffer >>>= 8
      bitCount -= 8
    }
  }

  put(header ? 5 : 3, 3)
  if (header) for (let index = 0; index < header.length; index += 2) put(header[index]!, header[index + 1]!)
  const literalCodes = canonicalCodes(literalLengths)
  const distCodes = canonicalCodes(distLengths)
  for (const token of tokens) {
    if (token < MATCH_FLAG) {
      put(literalCodes[token]!, literalLengths[token]!)
      continue
    }
    const length = (token >>> 16) & 0x1FF
    const distance = (token & 0xFFFF) + 1
    const lengthIndex = lengthSymbol(length)
    const distIndex = distSymbol(distance)
    put(literalCodes[257 + lengthIndex]!, literalLengths[257 + lengthIndex]!)
    put(length - LENGTH_BASE[lengthIndex]!, LENGTH_EXTRA[lengthIndex]!)
    put(distCodes[distIndex]!, distLengths[distIndex]!)
    put(distance - DIST_BASE[distIndex]!, DIST_EXTRA[distIndex]!)
  }
  put(literalCodes[256]!, literalLengths[256]!)
  if (bitCount > 0) output[position++] = bitBuffer & 255
  return output
}

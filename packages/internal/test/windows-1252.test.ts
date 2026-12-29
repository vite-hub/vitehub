import { describe, expect, it } from "vitest"

import { decodeText } from "../src/windows-1252.ts"

const expectedC1 = "€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008DŽ\u008F\u0090‘’“”•–—˜™š›œ\u009DžŸ"

describe("Windows-1252 decoding", () => {
  it("decodes C1 bytes from the Encoding Standard index", () => {
    expect(decodeText(new TextDecoder("windows-1252"), Uint8Array.of(0x41, 0x80, 0x81, 0x9F, 0xE9))).toBe("A€\u0081Ÿé")
    expect(decodeText(new TextDecoder("us-ascii"), Uint8Array.of(0x93, 0x94))).toBe("“”")
  })

  it("matches the Encoding Standard for every byte 0x00..0xFF and preserves BOM bytes", () => {
    const decoder = new TextDecoder("windows-1252")
    const allBytes = Uint8Array.from({ length: 256 }, (_, byte) => byte)
    let expected = ""
    for (let byte = 0; byte < 256; byte += 1) {
      expected += byte >= 0x80 && byte <= 0x9F ? expectedC1[byte - 0x80]! : String.fromCharCode(byte)
    }
    expect(decodeText(decoder, allBytes)).toBe(expected)
    expect(decodeText(decoder, new Uint8Array(0))).toBe("")
    expect(decodeText(decoder, Uint8Array.of(0xEF, 0xBB, 0xBF, 0x41))).toBe("ï»¿A")
    const noC1 = Uint8Array.from({ length: 128 }, (_, index) => index < 96 ? index : index + 64)
    let expectedNoC1 = ""
    for (const byte of noC1) expectedNoC1 += String.fromCharCode(byte)
    expect(decodeText(decoder, noC1)).toBe(expectedNoC1)
  })

  it("leaves other encodings to TextDecoder", () => {
    expect(decodeText(new TextDecoder(), Uint8Array.of(0xC3, 0xA9))).toBe("é")
  })
})

const c1 = "€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008DŽ\u008F\u0090‘’“”•–—˜™š›œ\u009DžŸ"
const latin1Decoder = new TextDecoder("latin1")
const nativeWindows1252 = latin1Decoder.decode(Uint8Array.from({ length: 32 }, (_, index) => 0x80 + index)) === c1
const c1TestPattern = /[\u0080\u0082-\u008C\u008E\u0091-\u009C\u009E\u009F]/
const c1ReplacePattern = /[\u0080\u0082-\u008C\u008E\u0091-\u009C\u009E\u009F]/g

/**
 * Decode `bytes` with `decoder`. Node.js 22.18 decodes Windows-1252 C1 bytes as Latin-1,
 * so this decodes Windows-1252 from the Encoding Standard index on every runtime.
 */
export function decodeText(decoder: { readonly encoding: string, decode(input: Uint8Array): string }, bytes: Uint8Array): string {
  if (decoder.encoding !== "windows-1252") return decoder.decode(bytes)
  const text = latin1Decoder.decode(bytes)
  if (nativeWindows1252 || !c1TestPattern.test(text)) return text
  return text.replace(c1ReplacePattern, character => c1[character.charCodeAt(0) - 0x80]!)
}

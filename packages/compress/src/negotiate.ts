/**
 * Contract: parses `Accept-Encoding` headers per RFC 9110 section 12.5.3 and selects one offered encoding.
 * Ties go to the earlier entry in `encodings`. `x-gzip` maps to `gzip`, invalid q-values are ignored,
 * an explicit `q=0` refuses that encoding even if listed again or matched by `*`,
 * and identity wins when its weight is strictly higher than the best offered encoding.
 * Does not inspect response headers, media types, or compression codecs.
 */
import type { Encoding } from "./types.ts"

/** The outcome of reading `Accept-Encoding` (RFC 9110 section 12.5.3). */
export interface Negotiation {
  /** The encoding to write, or `undefined` for identity. */
  encoding: Encoding | undefined
  /** Whether the client refused identity (`identity;q=0`, or `*;q=0` without `identity` listed). */
  identityRefused: boolean
}

const QVALUE = /^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/

/** Picks the encoding with the highest q among `encodings`, ties going to the earlier one. */
export function negotiate(header: string | null, encodings: readonly Encoding[]): Negotiation {
  if (header === null) return { encoding: undefined, identityRefused: false }
  const weights = new Map<string, number>()
  for (const element of header.split(",")) {
    const [name = "", ...params] = element.split(";").map(part => part.trim().toLowerCase())
    const q = params.find(param => param.startsWith("q="))?.slice(2) ?? "1"
    if (!name || !QVALUE.test(q)) continue
    const key = name === "x-gzip" ? "gzip" : name
    const weight = Number(q)
    const seen = weights.get(key)
    weights.set(key, seen === undefined ? weight : seen && weight && Math.max(seen, weight))
  }
  const any = weights.get("*")
  const identityWeight = weights.get("identity") ?? any
  let encoding: Encoding | undefined
  let best = 0
  for (const candidate of encodings) {
    const weight = weights.get(candidate) ?? any ?? 0
    if (weight > best) [encoding, best] = [candidate, weight]
  }
  if (identityWeight !== undefined && identityWeight > best) {
    encoding = undefined
  }
  return { encoding, identityRefused: identityWeight === 0 }
}

import { runInNewContext } from "node:vm"

import fc from "fast-check"

const defaultSeed = 6099
const defaultRuns = 100

function readInteger(name: string, fallback: number): number {
  const raw = globalThis.process?.env?.[name]?.trim()
  if (!raw) return fallback
  const value = Number(raw)
  if (!Number.isSafeInteger(value)) throw new TypeError(`${name} must be an integer, not ${JSON.stringify(raw)}.`)
  return value
}

export function propertyRuns(): { numRuns: number, seed: number } {
  const numRuns = readInteger("VITEHUB_PROPERTY_RUNS", defaultRuns)
  if (numRuns < 1) throw new TypeError("VITEHUB_PROPERTY_RUNS must be 1 or more.")
  return { numRuns, seed: readInteger("VITEHUB_PROPERTY_SEED", defaultSeed) }
}

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue }

export const hostileKey: fc.Arbitrary<string> = fc.oneof(
  fc.constantFrom("__proto__", "constructor", "prototype", "toJSON", "then", "valueOf", "", " ", "\u0000", "a.b", "../x", "\u{1F600}", "a..", "...", "a:b.."),
  fc.string({ maxLength: 8, unit: "binary" }),
)

const hostileString = fc.oneof(
  fc.string({ maxLength: 16, unit: "binary" }),
  fc.constantFrom("\uD800", "\uDFFF", "\u202E", "\r\n", "</script>", "${x}", "%00", "null", "undefined", "NaN", "-0"),
)

const hostileNumber = fc.oneof(
  fc.double({ noDefaultInfinity: true, noNaN: true }),
  fc.constantFrom(0, -0, Number.MAX_SAFE_INTEGER, Number.MIN_SAFE_INTEGER, Number.MAX_VALUE, Number.MIN_VALUE, 2 ** 53 + 1),
)

export const hostileJson: fc.Arbitrary<JsonValue> = fc.letrec<{ value: JsonValue }>(tie => ({
  value: fc.oneof(
    { depthSize: "small", withCrossShrink: true },
    fc.constant(null),
    fc.boolean(),
    hostileNumber,
    hostileString,
    fc.array(tie("value"), { maxLength: 4 }),
    fc.dictionary(hostileKey, tie("value"), { maxKeys: 4 }),
  ),
})).value

const foreignSources = [
  "new Date(0)",
  "new Date('invalid')",
  "new Date(8.64e15)",
  "new Error('foreign secret')",
  "new TypeError('foreign secret')",
  "new RangeError('foreign secret')",
  "Object.assign(new Error('foreign secret'), { code: 'FOREIGN_CODE', status: 409 })",
  "({ a: 1 })",
  "Object.create(null)",
  "[1, 'two', null]",
  "new Map([['a', 1]])",
  "(() => 'foreign')",
  "Object.create(Error.prototype)",
]

export const crossRealmValue: fc.Arbitrary<unknown> = fc.constantFrom(...foreignSources).map(source => runInNewContext(source))

export const crossRealmError: fc.Arbitrary<Error> = fc.tuple(fc.constantFrom("Error", "TypeError", "RangeError", "SyntaxError"), hostileString)
  .map(([kind, message]) => runInNewContext(`new ${kind}(message)`, { message }) as Error)

const pathSegment = fc.oneof(
  fc.constantFrom("..", ".", "", "a", "b c", "\u00E9", "e\u0301", "\u{1F600}", "%2e%2e", "a\\b", "con", "\u0000"),
  fc.string({ maxLength: 6, unit: "grapheme" }),
)

export const hostilePath: fc.Arbitrary<string> = fc.tuple(
  fc.constantFrom("", "/", "\\", "C:\\", "C:/", "//", "./", "~/"),
  fc.array(pathSegment, { maxLength: 5 }),
  fc.constantFrom("/", "\\"),
).map(([prefix, segments, separator]) => `${prefix}${segments.join(separator)}`)

export const duration: fc.Arbitrary<{ milliseconds: number, text: string }> = fc.tuple(
  fc.nat({ max: 10_000 }),
  fc.constantFrom(
    ["ms", 1], ["milliseconds", 1], ["s", 1_000], ["sec", 1_000], ["seconds", 1_000], ["m", 60_000], ["min", 60_000],
    ["minutes", 60_000], ["h", 3_600_000], ["hr", 3_600_000], ["hours", 3_600_000], ["d", 86_400_000], ["days", 86_400_000],
    ["w", 604_800_000], ["weeks", 604_800_000],
  ),
  fc.constantFrom("", " "),
  fc.boolean(),
).map(([amount, [unit, size], space, upper]) => ({
  milliseconds: amount * size,
  text: `${amount}${space}${upper ? unit.toUpperCase() : unit}`,
}))

interface ParsedCron {
  minutes: number[]
  hours: number[]
  days: number[]
  months: number[]
  weekdays: number[]
}

type NameKind = 0 | 1 | 2

const NAME_NONE: NameKind = 0
const NAME_MONTH: NameKind = 1
const NAME_WEEKDAY: NameKind = 2

function invalidCron(error: SyntaxError | RangeError) {
  return Object.assign(error, {
    code: "CRON_INVALID_EXPRESSION",
    why: error.message,
    fix: "Use five space-separated fields, such as 0 9 * * 1-5. Use complete numbers, ascending ranges and positive steps.",
  })
}

const ALL_MINUTES = Array.from({ length: 60 }, (_, i) => i)
const ALL_HOURS = Array.from({ length: 24 }, (_, i) => i)
const ALL_DAYS = Array.from({ length: 31 }, (_, i) => i + 1)
const ALL_MONTHS = Array.from({ length: 12 }, (_, i) => i)
const ALL_WEEKDAYS = Array.from({ length: 7 }, (_, i) => i)

const CACHE_LIMIT = 256
const cache = new Map<string, ParsedCron>()

function isWordCode(code: number): boolean {
  return (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95
}

function parseDigits(str: string, start: number, end: number): number {
  if (start >= end) return -1
  let value = 0
  for (let i = start; i < end; i++) {
    const code = str.charCodeAt(i)
    if (code < 48 || code > 57) return -1
    value = value * 10 + (code - 48)
  }
  return value
}

function parseMonthName(str: string, start: number, end: number): number {
  if (end - start !== 3) return -1
  const c0 = str.charCodeAt(start)
  const c1 = str.charCodeAt(start + 1)
  const c2 = str.charCodeAt(start + 2)
  if ((c0 | c1 | c2) >= 128) return -1
  switch (((c0 | 32) << 16) | ((c1 | 32) << 8) | (c2 | 32)) {
    case 0x6A616E: return 1
    case 0x666562: return 2
    case 0x6D6172: return 3
    case 0x617072: return 4
    case 0x6D6179: return 5
    case 0x6A756E: return 6
    case 0x6A756C: return 7
    case 0x617567: return 8
    case 0x736570: return 9
    case 0x6F6374: return 10
    case 0x6E6F76: return 11
    case 0x646563: return 12
    default: return -1
  }
}

function parseWeekdayName(str: string, start: number, end: number): number {
  if (end - start !== 3) return -1
  const c0 = str.charCodeAt(start)
  const c1 = str.charCodeAt(start + 1)
  const c2 = str.charCodeAt(start + 2)
  if ((c0 | c1 | c2) >= 128) return -1
  switch (((c0 | 32) << 16) | ((c1 | 32) << 8) | (c2 | 32)) {
    case 0x6D6F6E: return 1
    case 0x747565: return 2
    case 0x776564: return 3
    case 0x746875: return 4
    case 0x667269: return 5
    case 0x736174: return 6
    case 0x73756E: return 7
    default: return -1
  }
}

function parseValue(str: string, start: number, end: number, min: number, max: number, kind: NameKind): number {
  const numeric = parseDigits(str, start, end)
  if (numeric >= 0) {
    if (numeric >= min && numeric <= max) return numeric
    const token = str.slice(start, end)
    throw invalidCron(new RangeError(`Failed to parse ${token}: ${token} is outside of constraint range of ${min} - ${max}.`))
  }
  if (kind === NAME_MONTH) {
    const named = parseMonthName(str, start, end)
    if (named >= 0) return named
  }
  else if (kind === NAME_WEEKDAY) {
    const named = parseWeekdayName(str, start, end)
    if (named >= 0) return named
  }
  const token = str.slice(start, end)
  throw invalidCron(new SyntaxError(`Failed to parse ${token}: ${token} is NaN.`))
}

function parseField(
  str: string,
  fStart: number,
  fEnd: number,
  min: number,
  max: number,
  kind: NameKind,
  all: number[],
): number[] {
  const fieldLen = fEnd - fStart
  if (fieldLen === 1) {
    const c = str.charCodeAt(fStart)
    if (c === 42) return all
    const digit = c - 48
    if (digit >= 0 && digit <= 9 && digit >= min && digit <= max) {
      return [kind === NAME_WEEKDAY && digit === 7 ? 0 : digit - (kind === NAME_MONTH ? 1 : 0)]
    }
  }
  else if (fieldLen === 2) {
    const c0 = str.charCodeAt(fStart) - 48
    const c1 = str.charCodeAt(fStart + 1) - 48
    if (c0 >= 0 && c0 <= 9 && c1 >= 0 && c1 <= 9) {
      const v = c0 * 10 + c1
      if (v >= min && v <= max) return [kind === NAME_WEEKDAY && v === 7 ? 0 : v - (kind === NAME_MONTH ? 1 : 0)]
    }
  }

  const offset = kind === NAME_MONTH ? 1 : 0
  const base = min - offset

  let lo = 0
  let hi = 0
  let pStart = fStart
  while (true) {
    let pEnd = pStart
    while (pEnd < fEnd && str.charCodeAt(pEnd) !== 44) pEnd++

    let slash = -1
    let dash = -1
    let validRangeSyntax = true
    for (let i = pStart; i < pEnd; i++) {
      const c = str.charCodeAt(i)
      if (c === 47) {
        if (slash !== -1) {
          validRangeSyntax = false
          break
        }
        slash = i
      }
      else if (c === 45 && slash === -1) {
        if (dash !== -1) {
          validRangeSyntax = false
          break
        }
        dash = i
      }
    }

    const baseEnd = slash === -1 ? pEnd : slash
    let isRange = false
    let step = 1

    if (validRangeSyntax) {
      let stepOk = true
      if (slash !== -1) {
        step = parseDigits(str, slash + 1, pEnd)
        stepOk = step >= 0
      }
      if (stepOk) {
        if (baseEnd - pStart === 1 && str.charCodeAt(pStart) === 42) {
          isRange = true
        }
        else if (dash > pStart && dash + 1 < baseEnd) {
          let wordsOk = true
          for (let i = pStart; i < dash; i++) {
            if (!isWordCode(str.charCodeAt(i))) {
              wordsOk = false
              break
            }
          }
          if (wordsOk) {
            for (let i = dash + 1; i < baseEnd; i++) {
              if (!isWordCode(str.charCodeAt(i))) {
                wordsOk = false
                break
              }
            }
          }
          isRange = wordsOk
        }
      }
    }

    if (!isRange) {
      const v = parseValue(str, pStart, pEnd, min, max, kind)
      const bit = (kind === NAME_WEEKDAY && v === 7 ? 0 : v - offset) - base
      if (bit < 30) lo |= 1 << bit
      else hi |= 1 << (bit - 30)
    }
    else {
      let start = dash === -1 ? min : parseValue(str, pStart, dash, min, max, kind)
      const end = dash === -1 ? max : parseValue(str, dash + 1, baseEnd, min, max, kind)
      if (kind === NAME_WEEKDAY && start === 7 && end !== 7) start = 0
      if (start > end || !Number.isSafeInteger(step) || step < 1) {
        throw invalidCron(new RangeError(`Invalid cron range: ${str.slice(pStart, pEnd)}`))
      }
      for (let n = start; n <= end; n += step) {
        const bit = (kind === NAME_WEEKDAY && n === 7 ? 0 : n - offset) - base
        if (bit < 30) lo |= 1 << bit
        else hi |= 1 << (bit - 30)
      }
    }

    if (pEnd >= fEnd) break
    pStart = pEnd + 1
  }

  const out: number[] = []
  while (lo) {
    const bit = 31 - Math.clz32(lo & -lo)
    out.push(bit + base)
    lo &= lo - 1
  }
  while (hi) {
    const bit = 31 - Math.clz32(hi & -hi)
    out.push(bit + 30 + base)
    hi &= hi - 1
  }
  return out
}

function parseUncached(expression: string): ParsedCron {
  const len = expression.length
  let i = 0
  const s0 = 0
  while (i < len && expression.charCodeAt(i) !== 32) i++
  const e0 = i
  if (i >= len) throw invalidCron(new SyntaxError("Expected five cron fields."))
  while (i < len && expression.charCodeAt(i) === 32) i++

  const s1 = i
  while (i < len && expression.charCodeAt(i) !== 32) i++
  const e1 = i
  if (i >= len) throw invalidCron(new SyntaxError("Expected five cron fields."))
  while (i < len && expression.charCodeAt(i) === 32) i++

  const s2 = i
  while (i < len && expression.charCodeAt(i) !== 32) i++
  const e2 = i
  if (i >= len) throw invalidCron(new SyntaxError("Expected five cron fields."))
  while (i < len && expression.charCodeAt(i) === 32) i++

  const s3 = i
  while (i < len && expression.charCodeAt(i) !== 32) i++
  const e3 = i
  if (i >= len) throw invalidCron(new SyntaxError("Expected five cron fields."))
  while (i < len && expression.charCodeAt(i) === 32) i++

  const s4 = i
  while (i < len && expression.charCodeAt(i) !== 32) i++
  const e4 = i
  if (i < len) throw invalidCron(new SyntaxError("Expected five cron fields."))

  return {
    minutes: parseField(expression, s0, e0, 0, 59, NAME_NONE, ALL_MINUTES),
    hours: parseField(expression, s1, e1, 0, 23, NAME_NONE, ALL_HOURS),
    days: parseField(expression, s2, e2, 1, 31, NAME_NONE, ALL_DAYS),
    months: parseField(expression, s3, e3, 1, 12, NAME_MONTH, ALL_MONTHS),
    weekdays: parseField(expression, s4, e4, 0, 7, NAME_WEEKDAY, ALL_WEEKDAYS),
  }
}

function cloneCron(parsed: ParsedCron): ParsedCron {
  return {
    minutes: parsed.minutes.slice(),
    hours: parsed.hours.slice(),
    days: parsed.days.slice(),
    months: parsed.months.slice(),
    weekdays: parsed.weekdays.slice(),
  }
}

export function parseCronExpression(expression: string): ParsedCron {
  const cached = cache.get(expression)
  if (cached) return cloneCron(cached)
  const parsed = parseUncached(expression)
  if (cache.size >= CACHE_LIMIT) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) cache.delete(oldest)
  }
  cache.set(expression, parsed)
  return cloneCron(parsed)
}

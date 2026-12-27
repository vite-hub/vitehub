import { parseCronExpression } from "cron-schedule"

import { scheduleErrorDiagnostics } from "../error-diagnostics.ts"

const weekdayIndexes = new Map([
  ["Sun", 0], ["Mon", 1], ["Tue", 2], ["Wed", 3], ["Thu", 4], ["Fri", 5], ["Sat", 6],
])
const minuteMs = 60_000
const hourMinutes = 60
const hourMs = hourMinutes * minuteMs
const dayMinutes = 24 * hourMinutes
const dayMs = dayMinutes * minuteMs
const maxOccurrenceSearchMs = 8 * 366 * dayMs
const maxDateMs = 8_640_000_000_000_000
const segmentSpanMs = 14 * dayMs
const minWorldOffsetMs = -12 * hourMs
const maxWorldOffsetMs = 15 * hourMs
const maxParsedCronCacheSize = 512
const timeZoneFormatters = new Map<string, Intl.DateTimeFormat>()

interface ParsedScheduleCron {
  allDays: boolean
  allHours: boolean
  allMinutes: boolean
  allWeekdays: boolean
  dayMask: number
  days: readonly number[]
  hasPossibleDate: boolean
  hourMask: number
  hours: readonly number[]
  minuteMask: Uint8Array
  minutes: readonly number[]
  monthMask: number
  months: readonly number[]
  weekdayMask: number
  weekdays: readonly number[]
}

const parsedScheduleCrons = new Map<string, ParsedScheduleCron>()

/** The cron fields of one Schedule that the process checks. `timeZone` defaults to UTC. */
export interface ScheduleCronRecord {
  cron: string
  id: string
  timeZone?: string
}

interface ScheduleDateFields {
  day: number
  hour: number
  minute: number
  month: number
  weekday: number
  year: number
}

function toBitMask(values: readonly number[]): number {
  let mask = 0
  for (const value of values) mask |= 1 << value
  return mask
}

function sortedUnique(values: readonly number[]): number[] {
  return [...new Set(values)].sort((left, right) => left - right)
}

function buildParsedCron(expression: string): ParsedScheduleCron {
  const raw = parseCronExpression(expression)
  const months = sortedUnique(raw.months)
  const days = sortedUnique(raw.days)
  const weekdays = sortedUnique(raw.weekdays)
  const hours = sortedUnique(raw.hours)
  const minutes = sortedUnique(raw.minutes)
  const minuteMask = new Uint8Array(hourMinutes)
  for (const minute of minutes) minuteMask[minute] = 1
  return {
    allDays: days.length === 31,
    allHours: hours.length === 24,
    allMinutes: minutes.length === hourMinutes,
    allWeekdays: weekdays.length === 7,
    dayMask: toBitMask(days),
    days,
    hasPossibleDate: weekdays.length < 7 || months.some(month => days.some(day => day <= daysInMonth(2000, month))),
    hourMask: toBitMask(hours),
    hours,
    minuteMask,
    minutes,
    monthMask: toBitMask(months),
    months,
    weekdayMask: toBitMask(weekdays),
    weekdays,
  }
}

function timeZoneFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = timeZoneFormatters.get(timeZone)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", { day: "numeric", hour: "numeric", hourCycle: "h23", minute: "numeric", month: "numeric", timeZone, weekday: "short", year: "numeric" })
    timeZoneFormatters.set(timeZone, formatter)
  }
  return formatter
}

function scheduleDateFields(scheduledAt: Date, timeZone: string | undefined): ScheduleDateFields {
  if (!timeZone || timeZone === "UTC") return { day: scheduledAt.getUTCDate(), hour: scheduledAt.getUTCHours(), minute: scheduledAt.getUTCMinutes(), month: scheduledAt.getUTCMonth(), weekday: scheduledAt.getUTCDay(), year: scheduledAt.getUTCFullYear() }
  let day = Number.NaN
  let hour = Number.NaN
  let minute = Number.NaN
  let month = Number.NaN
  let weekday: number | undefined
  let year = Number.NaN
  for (const part of timeZoneFormatter(timeZone).formatToParts(scheduledAt)) {
    switch (part.type) {
      case "day":
        day = Number(part.value)
        break
      case "hour":
        hour = Number(part.value)
        break
      case "minute":
        minute = Number(part.value)
        break
      case "month":
        month = Number(part.value) - 1
        break
      case "weekday":
        weekday = weekdayIndexes.get(part.value)
        break
      case "year":
        year = Number(part.value)
        break
    }
  }
  if (weekday === undefined || !Number.isInteger(day) || !Number.isInteger(hour) || !Number.isInteger(minute) || !Number.isInteger(month) || !Number.isInteger(year)) {
    throw scheduleErrorDiagnostics.SCHEDULE_R0022({ message: `Schedule time zone could not resolve calendar fields: ${timeZone}` })
  }
  return { day, hour, minute, month, weekday, year }
}

function parseScheduleCron(schedule: ScheduleCronRecord): ParsedScheduleCron {
  const expression = schedule.cron
  const cached = parsedScheduleCrons.get(expression)
  if (cached) return cached
  if (expression.trim().split(/\s+/).length !== 5) throw scheduleErrorDiagnostics.SCHEDULE_R0023({ message: `Schedule "${schedule.id}" must use a five-field cron expression.` })
  const cron = buildParsedCron(expression)
  if (parsedScheduleCrons.size >= maxParsedCronCacheSize) {
    const oldest = parsedScheduleCrons.keys().next().value
    if (oldest !== undefined) parsedScheduleCrons.delete(oldest)
  }
  parsedScheduleCrons.set(expression, cron)
  return cron
}

function matchesCronDate(cron: ParsedScheduleCron, fields: ScheduleDateFields): boolean {
  if ((cron.monthMask & (1 << fields.month)) === 0) return false
  const dayMatches = (cron.dayMask & (1 << fields.day)) !== 0
  const weekdayMatches = (cron.weekdayMask & (1 << fields.weekday)) !== 0
  if (!cron.allDays && !cron.allWeekdays) return dayMatches || weekdayMatches
  return dayMatches && weekdayMatches
}

function matchesCronHour(cron: ParsedScheduleCron, fields: ScheduleDateFields): boolean {
  return (cron.hourMask & (1 << fields.hour)) !== 0 && matchesCronDate(cron, fields)
}

function civilToEpochMs(year: number, month: number, day: number, hour: number, minute: number): number {
  const adjustedMonth = month + 1
  const adjustedYear = adjustedMonth <= 2 ? year - 1 : year
  const era = Math.floor(adjustedYear / 400)
  const yearOfEra = adjustedYear - era * 400
  const dayOfYear = Math.floor((153 * (adjustedMonth + (adjustedMonth > 2 ? -3 : 9)) + 2) / 5) + day - 1
  const dayOfEra = yearOfEra * 365 + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100) + dayOfYear
  const days = era * 146_097 + dayOfEra - 719_468
  return days * dayMs + (hour * hourMinutes + minute) * minuteMs
}

function localEpochMs(fields: ScheduleDateFields): number {
  return civilToEpochMs(fields.year, fields.month, fields.day, fields.hour, fields.minute)
}

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
}

const monthLengths = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]

function daysInMonth(year: number, month: number): number {
  return month === 1 && isLeapYear(year) ? 29 : monthLengths[month]!
}

const sakamotoOffsets = [0, 3, 2, 5, 0, 3, 5, 1, 4, 6, 2, 4]

function dayOfWeek(year: number, month: number, day: number): number {
  const adjustedYear = month < 2 ? year - 1 : year
  const dow = (adjustedYear + Math.floor(adjustedYear / 4) - Math.floor(adjustedYear / 100) + Math.floor(adjustedYear / 400) + sakamotoOffsets[month]! + day) % 7
  return dow < 0 ? dow + 7 : dow
}

function firstAtOrAfter(sorted: readonly number[], target: number): number | undefined {
  for (let index = 0; index < sorted.length; index++) {
    const value = sorted[index]!
    if (value >= target) return value
  }
  return undefined
}

function matchesDayOfMonth(cron: ParsedScheduleCron, day: number, weekday: number): boolean {
  const dayMatches = (cron.dayMask & (1 << day)) !== 0
  const weekdayMatches = (cron.weekdayMask & (1 << weekday)) !== 0
  if (!cron.allDays && !cron.allWeekdays) return dayMatches || weekdayMatches
  return dayMatches && weekdayMatches
}

function nextMatchingDayInMonth(cron: ParsedScheduleCron, year: number, month: number, startDay: number): number | undefined {
  const limit = daysInMonth(year, month)
  if (startDay > limit) return undefined
  if (cron.allWeekdays) {
    const day = firstAtOrAfter(cron.days, startDay)
    return day !== undefined && day <= limit ? day : undefined
  }
  let weekday = dayOfWeek(year, month, startDay)
  for (let day = startDay; day <= limit; day++) {
    if (matchesDayOfMonth(cron, day, weekday)) return day
    weekday = weekday === 6 ? 0 : weekday + 1
  }
  return undefined
}

function nextMatchingWallClock(cron: ParsedScheduleCron, fromLocalMs: number, maxLocalMs: number): number | undefined {
  if (fromLocalMs > maxLocalMs || !cron.months.length || !cron.days.length || !cron.weekdays.length || !cron.hours.length || !cron.minutes.length) return undefined
  const calendarShift = maxLocalMs > maxDateMs ? 146_097 * dayMs : 0
  const maxDate = new Date(maxLocalMs - calendarShift)
  const maxYear = maxDate.getUTCFullYear()
  const startDate = new Date(fromLocalMs - calendarShift)
  let year = startDate.getUTCFullYear()
  let month = startDate.getUTCMonth()
  let day = startDate.getUTCDate()
  let hour = startDate.getUTCHours()
  let minute = startDate.getUTCMinutes()
  const firstMonth = cron.months[0]!
  const firstHour = cron.hours[0]!
  const firstMinute = cron.minutes[0]!

  while (year <= maxYear) {
    const nextMonth = firstAtOrAfter(cron.months, month)
    if (nextMonth === undefined) {
      year++
      month = firstMonth
      day = 1
      hour = firstHour
      minute = firstMinute
      continue
    }
    if (nextMonth !== month) {
      month = nextMonth
      day = 1
      hour = firstHour
      minute = firstMinute
    }

    const nextDay = nextMatchingDayInMonth(cron, year, month, day)
    if (nextDay === undefined) {
      month++
      if (month > 11) {
        year++
        month = firstMonth
      }
      day = 1
      hour = firstHour
      minute = firstMinute
      continue
    }
    if (nextDay !== day) {
      day = nextDay
      hour = firstHour
      minute = firstMinute
    }

    const nextHour = firstAtOrAfter(cron.hours, hour)
    if (nextHour === undefined) {
      day++
      hour = firstHour
      minute = firstMinute
      continue
    }
    if (nextHour !== hour) {
      hour = nextHour
      minute = firstMinute
    }

    const nextMinute = firstAtOrAfter(cron.minutes, minute)
    if (nextMinute === undefined) {
      hour++
      minute = firstMinute
      if (hour > 23) {
        day++
        hour = firstHour
      }
      continue
    }

    const candidate = civilToEpochMs(year, month, day, hour, nextMinute) + calendarShift
    return candidate <= maxLocalMs ? candidate : undefined
  }
  return undefined
}

function sameLocalMinute(left: ScheduleDateFields, right: ScheduleDateFields): boolean {
  return left.minute === right.minute && left.hour === right.hour && left.day === right.day && left.month === right.month && left.year === right.year
}

function isRepeatedFixedLocalTime(cron: ParsedScheduleCron, fields: ScheduleDateFields, scheduledAt: Date, timeZone: string | undefined): boolean {
  if (!timeZone || timeZone === "UTC" || cron.allMinutes || cron.allHours) return false
  const previous = new Date(scheduledAt.getTime() - dayMinutes * minuteMs)
  const currentOffset = localEpochMs(fields) - scheduledAt.getTime()
  const previousFields = scheduleDateFields(previous, timeZone)
  const previousOffset = localEpochMs(previousFields) - previous.getTime()
  if (previousOffset <= currentOffset) return false
  const firstOccurrence = new Date(scheduledAt.getTime() - (previousOffset - currentOffset))
  return sameLocalMinute(scheduleDateFields(firstOccurrence, timeZone), fields)
}

function matchesSkippedLocalTime(cron: ParsedScheduleCron, fields: ScheduleDateFields, scheduledAt: Date, timeZone: string | undefined): boolean {
  if (!timeZone || timeZone === "UTC") return false
  const currentOffset = localEpochMs(fields) - scheduledAt.getTime()
  const previous = new Date(scheduledAt.getTime() - dayMinutes * minuteMs)
  const previousOffset = localEpochMs(scheduleDateFields(previous, timeZone)) - previous.getTime()
  if (previousOffset >= currentOffset) return false
  const beforeGap = new Date(scheduledAt.getTime() - (currentOffset - previousOffset))
  if (localEpochMs(scheduleDateFields(beforeGap, timeZone)) - beforeGap.getTime() !== previousOffset) return false
  const skipped = scheduleDateFields(new Date(scheduledAt.getTime() + previousOffset), undefined)
  return cron.minuteMask[skipped.minute] === 1 && matchesCronHour(cron, skipped)
}

/** Returns `true` when `schedule` is due at the exact minute `scheduledAt`. */
export function isScheduleDue(schedule: ScheduleCronRecord, scheduledAt: Date): boolean {
  if (scheduledAt.getUTCSeconds() !== 0 || scheduledAt.getUTCMilliseconds() !== 0) return false
  const cron = parseScheduleCron(schedule)
  const fields = scheduleDateFields(scheduledAt, schedule.timeZone)
  if (cron.minuteMask[fields.minute] === 1 && matchesCronHour(cron, fields)) return !isRepeatedFixedLocalTime(cron, fields, scheduledAt, schedule.timeZone)
  return matchesSkippedLocalTime(cron, fields, scheduledAt, schedule.timeZone)
}

/** Minutes east of UTC that `timeZone` uses at `at`, such as `120` for Madrid in summer. */
export function timeZoneOffsetMinutes(at: Date, timeZone: string): number {
  const minute = new Date(Math.floor(at.getTime() / minuteMs) * minuteMs)
  return Math.round((localEpochMs(scheduleDateFields(minute, timeZone)) - minute.getTime()) / minuteMs)
}

function offsetMsAt(utcMs: number, timeZone: string): number {
  return localEpochMs(scheduleDateFields(new Date(utcMs), timeZone)) - utcMs
}

function findTransitionMinute(lowUtc: number, highUtc: number, lowOffset: number, getOffset: (utcMs: number) => number): number {
  let low = Math.floor(lowUtc / minuteMs)
  let high = Math.floor(highUtc / minuteMs)
  while (low + 1 < high) {
    const mid = Math.floor((low + high) / 2)
    if (getOffset(mid * minuteMs) === lowOffset) low = mid
    else high = mid
  }
  return high * minuteMs
}

function pushOffsetCandidates(cron: ParsedScheduleCron, zoneStart: number, zoneEnd: number, offset: number, candidates: number[]): void {
  const maxLocal = zoneEnd - minuteMs + offset
  let localCursor = zoneStart + offset
  while (localCursor <= maxLocal) {
    const matchLocal = nextMatchingWallClock(cron, localCursor, maxLocal)
    if (matchLocal === undefined) break
    candidates.push(matchLocal - offset)
    localCursor = matchLocal + minuteMs
  }
}

function collectTransitionZone(
  schedule: ScheduleCronRecord,
  cron: ParsedScheduleCron,
  zoneStart: number,
  zoneEnd: number,
  offCurrent: number,
  offPrev: number,
  limit: number,
  results: Date[],
): void {
  const candidates: number[] = []
  pushOffsetCandidates(cron, zoneStart, zoneEnd, offCurrent, candidates)
  if (offPrev < offCurrent) pushOffsetCandidates(cron, zoneStart, zoneEnd, offPrev, candidates)
  if (!candidates.length) return
  candidates.sort((left, right) => left - right)
  let previous = Number.NaN
  for (const utc of candidates) {
    if (utc === previous) continue
    previous = utc
    const candidate = new Date(utc)
    if (isScheduleDue(schedule, candidate)) {
      results.push(candidate)
      if (results.length >= limit) return
    }
  }
}

/** Returns up to `limit` due UTC instants in `[startMs, endMs)`, where `startMs` is minute-aligned. */
export function scheduleOccurrencesBetween(schedule: ScheduleCronRecord, startMs: number, endMs: number, limit: number = Number.POSITIVE_INFINITY): Date[] {
  if (limit < 1 || startMs >= endMs) return []
  const cron = parseScheduleCron(schedule)
  const timeZone = schedule.timeZone
  if (!cron.hasPossibleDate) {
    if (timeZone && timeZone !== "UTC") timeZoneFormatter(timeZone)
    return []
  }
  const results: Date[] = []

  if (!timeZone || timeZone === "UTC") {
    const maxLocal = endMs - minuteMs
    let cursor = startMs
    while (results.length < limit && cursor <= maxLocal) {
      const match = nextMatchingWallClock(cron, cursor, maxLocal)
      if (match === undefined) break
      results.push(new Date(match))
      cursor = match + minuteMs
    }
    return results
  }

  const offsets = new Map<number, number>()
  const getOffset = (utcMs: number) => {
    const cached = offsets.get(utcMs)
    if (cached !== undefined) return cached
    const offset = offsetMsAt(utcMs, timeZone)
    offsets.set(utcMs, offset)
    return offset
  }
  let cursor = startMs
  while (results.length < limit && cursor < endMs) {
    const offStart = getOffset(cursor)
    const offPrev = getOffset(cursor - dayMs)
    const probeEnd = Math.min(cursor + segmentSpanMs, endMs - minuteMs)
    const offEnd = probeEnd > cursor ? getOffset(probeEnd) : offStart
    let segEnd = probeEnd
    if (offEnd !== offStart) {
      segEnd = findTransitionMinute(cursor, probeEnd, offStart, getOffset) - minuteMs
    }

    let cleanStart = cursor
    if (offPrev !== offStart) {
      const transition = findTransitionMinute(cursor - dayMs, cursor, offPrev, getOffset)
      const delta = Math.abs(offStart - offPrev)
      const zoneEnd = Math.min(segEnd + minuteMs, transition + delta)
      if (cursor < zoneEnd) {
        collectTransitionZone(schedule, cron, cursor, zoneEnd, offStart, offPrev, limit, results)
        if (results.length >= limit) return results
        cleanStart = zoneEnd
      }
    }

    if (cleanStart <= segEnd) {
      const maxLocal = segEnd + offStart
      let localCursor = cleanStart + offStart
      while (results.length < limit && localCursor <= maxLocal) {
        const matchLocal = nextMatchingWallClock(cron, localCursor, maxLocal)
        if (matchLocal === undefined) break
        results.push(new Date(matchLocal - offStart))
        localCursor = matchLocal + minuteMs
      }
      if (results.length >= limit) return results
    }

    const nextUtc = segEnd + minuteMs
    if (nextUtc >= endMs) break

    const nextAnyLocal = nextMatchingWallClock(cron, nextUtc + minWorldOffsetMs, endMs - minuteMs + maxWorldOffsetMs)
    if (nextAnyLocal === undefined) break
    const safeJump = nextAnyLocal - maxWorldOffsetMs
    cursor = safeJump > nextUtc ? safeJump : nextUtc
  }

  return results
}

/**
 * Returns up to `limit` upcoming UTC instants strictly after `from` where `isScheduleDue(schedule, instant)` is true.
 * Uses the exact same cron, IANA time zone, and DST rules as dispatch, bounded to an 8-year search window.
 */
export function nextScheduleOccurrences(schedule: ScheduleCronRecord, from: Date, limit: number): Date[] {
  if (!Number.isInteger(limit) || limit < 1) return []
  const startMs = Math.floor(from.getTime() / minuteMs) * minuteMs + minuteMs
  return scheduleOccurrencesBetween(schedule, startMs, Math.min(startMs + maxOccurrenceSearchMs, maxDateMs + minuteMs), limit)
}

/**
 * Returns the newest minute at or before `at` that the UTC `cron` matches, within one day, or the current minute.
 * This is an estimate for hosts without a scheduled timestamp, not an identity for delayed or retried deliveries.
 */
export function latestCronMinute(cron: string, at: Date): Date {
  const compiled = parseScheduleCron({ cron, id: cron })
  const latest = Math.floor(at.getTime() / minuteMs) * minuteMs
  const earliest = latest - dayMinutes * minuteMs
  if (!compiled.hasPossibleDate) return new Date(latest)
  for (let dayMsCursor = Math.floor(latest / dayMs) * dayMs; dayMsCursor + dayMs > earliest; dayMsCursor -= dayMs) {
    if (!matchesCronDate(compiled, scheduleDateFields(new Date(dayMsCursor), undefined))) continue
    for (let h = compiled.hours.length - 1; h >= 0; h--) {
      const hourStart = dayMsCursor + compiled.hours[h]! * hourMs
      if (hourStart > latest) continue
      if (hourStart + hourMs <= earliest) break
      for (let m = compiled.minutes.length - 1; m >= 0; m--) {
        const candidate = hourStart + compiled.minutes[m]! * minuteMs
        if (candidate <= latest && candidate > earliest) return new Date(candidate)
      }
    }
  }
  return new Date(latest)
}

const weekdayNames = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"]

/**
 * Returns `cron` with its weekday field written as names, such as `0 4 * * MON,FRI`. Cloudflare and Deno number
 * weekdays 1-7 from Sunday, so standard 0-6 numbers fire one day early or fail to deploy. Names have one meaning on
 * every host.
 */
export function cronWithWeekdayNames(cron: string): string {
  const fields = cron.trim().split(/\s+/)
  if (fields.length !== 5 || fields[4] === "*") return fields.join(" ")
  fields[4] = parseCronExpression(fields.join(" ")).weekdays.map(day => weekdayNames[day]).join(",")
  return fields.join(" ")
}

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
const maxDateMs = 8_640_000_000_000_000
const maxOccurrenceSearchMs = 8 * 366 * dayMs
const maxDaysByMonth = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const
const maxCompiledCronCacheSize = 256
const timeZoneFormatters = new Map<string, Intl.DateTimeFormat>()

type ScheduleCron = ReturnType<typeof parseCronExpression>

interface CompiledCron {
  bothDayAndWeekdayRestricted: boolean
  canRepeatFixedLocalTime: boolean
  cron: ScheduleCron
  dayMask: number
  firstMonth: number
  hasPossibleDate: boolean
  hourMask: number
  hours: readonly number[]
  minuteHi: number
  minuteLo: number
  minutes: readonly number[]
  monthMask: number
  weekdayMask: number
}

const parsedScheduleCrons = new WeakMap<ScheduleCronRecord, { expression: string, compiled: CompiledCron }>()
const compiledCronsByExpression = new Map<string, CompiledCron>()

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

function timeZoneFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = timeZoneFormatters.get(timeZone)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", { day: "numeric", hour: "numeric", hourCycle: "h23", minute: "numeric", month: "numeric", timeZone, weekday: "short", year: "numeric" })
    timeZoneFormatters.set(timeZone, formatter)
  }
  return formatter
}

function scheduleDateFields(scheduledAt: Date, timeZone: string | undefined): ScheduleDateFields {
  if (!timeZone || timeZone === "UTC") {
    return {
      day: scheduledAt.getUTCDate(),
      hour: scheduledAt.getUTCHours(),
      minute: scheduledAt.getUTCMinutes(),
      month: scheduledAt.getUTCMonth(),
      weekday: scheduledAt.getUTCDay(),
      year: scheduledAt.getUTCFullYear(),
    }
  }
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
  if (
    weekday === undefined
    || !Number.isInteger(day)
    || !Number.isInteger(hour)
    || !Number.isInteger(minute)
    || !Number.isInteger(month)
    || !Number.isInteger(year)
  ) {
    throw scheduleErrorDiagnostics.SCHEDULE_R0022({ message: `Schedule time zone could not resolve calendar fields: ${timeZone}` })
  }
  return { day, hour, minute, month, weekday, year }
}

function compileScheduleCron(cron: ScheduleCron): CompiledCron {
  let monthMask = 0
  let firstMonth = 12
  for (const month of cron.months) {
    monthMask |= 1 << month
    if (month < firstMonth) firstMonth = month
  }
  let dayMask = 0
  for (const day of cron.days) dayMask |= 1 << (day - 1)
  let weekdayMask = 0
  for (const weekday of cron.weekdays) weekdayMask |= 1 << weekday
  let hourMask = 0
  for (const hour of cron.hours) hourMask |= 1 << hour
  let minuteLo = 0
  let minuteHi = 0
  for (const minute of cron.minutes) {
    if (minute < 30) minuteLo |= 1 << minute
    else minuteHi |= 1 << (minute - 30)
  }
  const bothDayAndWeekdayRestricted = cron.days.length !== 31 && cron.weekdays.length !== 7
  const hasCalendarDayMatch = cron.months.some(month => cron.days.some(day => day <= maxDaysByMonth[month]!))
  const hasPossibleDate = cron.months.length > 0
    && cron.hours.length > 0
    && cron.minutes.length > 0
    && (cron.weekdays.length === 7
      ? hasCalendarDayMatch
      : cron.days.length === 31
        ? cron.weekdays.length > 0
        : cron.weekdays.length > 0 || hasCalendarDayMatch)
  return {
    bothDayAndWeekdayRestricted,
    canRepeatFixedLocalTime: cron.minutes.length !== hourMinutes && cron.hours.length !== 24,
    cron,
    dayMask,
    firstMonth,
    hasPossibleDate,
    hourMask,
    hours: cron.hours,
    minuteHi,
    minuteLo,
    minutes: cron.minutes,
    monthMask,
    weekdayMask,
  }
}

function parseScheduleCron(schedule: ScheduleCronRecord): CompiledCron {
  const expression = schedule.cron
  const cached = parsedScheduleCrons.get(schedule)
  if (cached?.expression === expression) return cached.compiled
  let compiled = compiledCronsByExpression.get(expression)
  if (!compiled) {
    if (expression.trim().split(/\s+/).length !== 5) throw scheduleErrorDiagnostics.SCHEDULE_R0023({ message: `Schedule "${schedule.id}" must use a five-field cron expression.` })
    compiled = compileScheduleCron(parseCronExpression(expression))
    if (compiledCronsByExpression.size >= maxCompiledCronCacheSize) compiledCronsByExpression.clear()
    compiledCronsByExpression.set(expression, compiled)
  }
  parsedScheduleCrons.set(schedule, { compiled, expression })
  return compiled
}

function matchesCronMinute(compiled: CompiledCron, minute: number): boolean {
  return minute < 30 ? (compiled.minuteLo & (1 << minute)) !== 0 : (compiled.minuteHi & (1 << (minute - 30))) !== 0
}

function matchesCronDateFields(compiled: CompiledCron, month: number, day: number, weekday: number): boolean {
  if ((compiled.monthMask & (1 << month)) === 0) return false
  const dayMatches = (compiled.dayMask & (1 << (day - 1))) !== 0
  const weekdayMatches = (compiled.weekdayMask & (1 << weekday)) !== 0
  return compiled.bothDayAndWeekdayRestricted ? dayMatches || weekdayMatches : dayMatches && weekdayMatches
}

function matchesCronHour(compiled: CompiledCron, fields: ScheduleDateFields): boolean {
  return (compiled.hourMask & (1 << fields.hour)) !== 0 && matchesCronDateFields(compiled, fields.month, fields.day, fields.weekday)
}

function localEpochMs(fields: ScheduleDateFields): number {
  if (fields.year >= 100) return Date.UTC(fields.year, fields.month, fields.day, fields.hour, fields.minute)
  const date = new Date(0)
  date.setUTCFullYear(fields.year, fields.month, fields.day)
  date.setUTCHours(fields.hour, fields.minute, 0, 0)
  return date.getTime()
}

function utcMidnightMs(year: number, month: number, day: number): number {
  if (year >= 100) return Date.UTC(year, month, day)
  const date = new Date(0)
  date.setUTCFullYear(year, month, day)
  date.setUTCHours(0, 0, 0, 0)
  return date.getTime()
}

function daysInUtcMonth(year: number, month: number): number {
  if (month === 1) return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28
  return maxDaysByMonth[month]!
}

function matchesLocalDay(compiled: CompiledCron, localDayMs: number): boolean {
  const date = new Date(localDayMs)
  return matchesCronDateFields(compiled, date.getUTCMonth(), date.getUTCDate(), date.getUTCDay())
}

function nextMatchingLocalDayMs(compiled: CompiledCron, startLocalDayMs: number, maxLocalDayMs: number): number | undefined {
  if (startLocalDayMs > maxLocalDayMs || !compiled.hasPossibleDate) return undefined
  const start = new Date(startLocalDayMs)
  let year = start.getUTCFullYear()
  let month = start.getUTCMonth()
  let day = start.getUTCDate()
  let weekday = start.getUTCDay()

  while (true) {
    const baseMs = utcMidnightMs(year, month, day)
    if (!Number.isFinite(baseMs) || baseMs > maxLocalDayMs) return undefined
    if ((compiled.monthMask & (1 << month)) === 0) {
      let nextMonth = month + 1
      while (nextMonth < 12 && (compiled.monthMask & (1 << nextMonth)) === 0) nextMonth++
      if (nextMonth < 12) {
        month = nextMonth
      }
      else {
        year++
        month = compiled.firstMonth
      }
      day = 1
      weekday = new Date(utcMidnightMs(year, month, 1)).getUTCDay()
      continue
    }
    const monthDays = daysInUtcMonth(year, month)
    for (let currentDay = day; currentDay <= monthDays; currentDay++) {
      if (matchesCronDateFields(compiled, month, currentDay, weekday)) {
        const matchMs = baseMs + (currentDay - day) * dayMs
        return matchMs <= maxLocalDayMs ? matchMs : undefined
      }
      weekday = weekday === 6 ? 0 : weekday + 1
    }
    month++
    if (month === 12) {
      month = 0
      year++
    }
    day = 1
  }
}

function sameLocalMinute(left: ScheduleDateFields, right: ScheduleDateFields): boolean {
  return left.minute === right.minute && left.hour === right.hour && left.day === right.day && left.month === right.month && left.year === right.year
}

function isRepeatedFixedLocalTime(compiled: CompiledCron, fields: ScheduleDateFields, scheduledAt: Date, timeZone: string | undefined): boolean {
  if (!timeZone || timeZone === "UTC" || !compiled.canRepeatFixedLocalTime) return false
  const previous = new Date(scheduledAt.getTime() - dayMinutes * minuteMs)
  const currentOffset = localEpochMs(fields) - scheduledAt.getTime()
  const previousFields = scheduleDateFields(previous, timeZone)
  const previousOffset = localEpochMs(previousFields) - previous.getTime()
  if (previousOffset <= currentOffset) return false
  const firstOccurrence = new Date(scheduledAt.getTime() - (previousOffset - currentOffset))
  return sameLocalMinute(scheduleDateFields(firstOccurrence, timeZone), fields)
}

function matchesSkippedLocalTime(compiled: CompiledCron, fields: ScheduleDateFields, scheduledAt: Date, timeZone: string | undefined): boolean {
  if (!timeZone || timeZone === "UTC") return false
  const currentOffset = localEpochMs(fields) - scheduledAt.getTime()
  const previous = new Date(scheduledAt.getTime() - dayMinutes * minuteMs)
  const previousOffset = localEpochMs(scheduleDateFields(previous, timeZone)) - previous.getTime()
  if (previousOffset >= currentOffset) return false
  const beforeGap = new Date(scheduledAt.getTime() - (currentOffset - previousOffset))
  if (localEpochMs(scheduleDateFields(beforeGap, timeZone)) - beforeGap.getTime() !== previousOffset) return false
  const skipped = scheduleDateFields(new Date(scheduledAt.getTime() + previousOffset), undefined)
  return matchesCronMinute(compiled, skipped.minute) && matchesCronHour(compiled, skipped)
}

function isScheduleDueCompiled(compiled: CompiledCron, timeZone: string | undefined, scheduledAt: Date): boolean {
  const fields = scheduleDateFields(scheduledAt, timeZone)
  if (matchesCronMinute(compiled, fields.minute) && matchesCronHour(compiled, fields)) {
    return !isRepeatedFixedLocalTime(compiled, fields, scheduledAt, timeZone)
  }
  return matchesSkippedLocalTime(compiled, fields, scheduledAt, timeZone)
}

/** Returns `true` when `schedule` is due at the exact minute `scheduledAt`. */
export function isScheduleDue(schedule: ScheduleCronRecord, scheduledAt: Date): boolean {
  if (scheduledAt.getUTCSeconds() !== 0 || scheduledAt.getUTCMilliseconds() !== 0) return false
  return isScheduleDueCompiled(parseScheduleCron(schedule), schedule.timeZone, scheduledAt)
}

function offsetMinutesAt(utcMinuteMs: number, timeZone: string): number {
  return Math.round((localEpochMs(scheduleDateFields(new Date(utcMinuteMs), timeZone)) - utcMinuteMs) / minuteMs)
}

/** Minutes east of UTC that `timeZone` uses at `at`, such as `120` for Madrid in summer. */
export function timeZoneOffsetMinutes(at: Date, timeZone: string): number {
  return offsetMinutesAt(Math.floor(at.getTime() / minuteMs) * minuteMs, timeZone)
}

function emitConstantOffsetWindow(
  compiled: CompiledCron,
  startMs: number,
  endMs: number,
  offsetMin: number,
  results: Date[],
  limit: number,
): void {
  const offsetMs = offsetMin * minuteMs
  let localCursor = startMs + offsetMs
  const localEnd = endMs + offsetMs
  while (results.length < limit && localCursor < localEnd) {
    const localDayMs = Math.floor(localCursor / dayMs) * dayMs
    if (matchesLocalDay(compiled, localDayMs)) {
      for (const hour of compiled.hours) {
        const hourStart = localDayMs + hour * hourMs
        if (hourStart + hourMs <= localCursor) continue
        if (hourStart >= localEnd) break
        for (const minute of compiled.minutes) {
          const candidateLocal = hourStart + minute * minuteMs
          if (candidateLocal < localCursor) continue
          if (candidateLocal >= localEnd) break
          results.push(new Date(candidateLocal - offsetMs))
          if (results.length >= limit) return
        }
      }
    }
    localCursor = localDayMs + dayMs
  }
}

/**
 * Returns up to `limit` upcoming UTC instants strictly after `from` where `isScheduleDue(schedule, instant)` is true.
 * Uses the exact same cron, IANA time zone, and DST rules as dispatch, bounded to an 8-year search window.
 */
export function nextScheduleOccurrences(schedule: ScheduleCronRecord, from: Date, limit: number): Date[] {
  if (!Number.isInteger(limit) || limit < 1) return []
  const compiled = parseScheduleCron(schedule)
  const timeZone = schedule.timeZone
  const startMs = Math.floor(from.getTime() / minuteMs) * minuteMs + minuteMs
  if (startMs > maxDateMs) return []
  const endMs = Math.min(startMs + maxOccurrenceSearchMs, maxDateMs + minuteMs)
  const results: Date[] = []

  if (!timeZone || timeZone === "UTC") {
    if (!compiled.hasPossibleDate) return results
    const maxLocalDayMs = Math.floor((endMs - minuteMs) / dayMs) * dayMs
    let cursor = startMs
    while (results.length < limit && cursor < endMs) {
      const cursorDayMs = Math.floor(cursor / dayMs) * dayMs
      const matchingDayMs = nextMatchingLocalDayMs(compiled, cursorDayMs, maxLocalDayMs)
      if (matchingDayMs === undefined) break
      const windowStart = matchingDayMs > cursor ? matchingDayMs : cursor
      const windowEnd = Math.min(matchingDayMs + dayMs, endMs)
      emitConstantOffsetWindow(compiled, windowStart, windowEnd, 0, results, limit)
      cursor = matchingDayMs + dayMs
    }
    return results
  }

  // Validate the time zone even when the cron has no matching calendar date.
  const offsetCache = new Map<number, number>()
  const getOffset = (utcMs: number): number => {
    let cached = offsetCache.get(utcMs)
    if (cached === undefined) {
      cached = offsetMinutesAt(Math.min(utcMs, maxDateMs), timeZone)
      offsetCache.set(utcMs, cached)
    }
    return cached
  }
  getOffset(startMs)
  if (!compiled.hasPossibleDate) return results

  const maxLocalDayMs = Math.floor((endMs + 24 * hourMs) / dayMs) * dayMs
  let cursor = startMs
  while (results.length < limit && cursor < endMs) {
    const offsetStart = getOffset(cursor)
    const offsetPrevDay = getOffset(cursor - dayMs)
    const windowEnd = Math.min(cursor + dayMs, endMs)
    const offsetMid = cursor + 12 * hourMs < windowEnd ? getOffset(cursor + 12 * hourMs) : offsetStart
    const offsetEnd = getOffset(windowEnd)

    if (offsetPrevDay === offsetStart && offsetStart === offsetMid && offsetMid === offsetEnd) {
      const offsetMs = offsetStart * minuteMs
      const startLocalDayMs = Math.floor((cursor + offsetMs) / dayMs) * dayMs
      const endLocalDayMs = Math.floor((windowEnd - minuteMs + offsetMs) / dayMs) * dayMs
      if (
        matchesLocalDay(compiled, startLocalDayMs)
        || (endLocalDayMs !== startLocalDayMs && matchesLocalDay(compiled, endLocalDayMs))
      ) {
        emitConstantOffsetWindow(compiled, cursor, windowEnd, offsetStart, results, limit)
        cursor = windowEnd
        continue
      }
      if (!matchesLocalDay(compiled, startLocalDayMs - dayMs)) {
        const nextLocalDay = nextMatchingLocalDayMs(compiled, endLocalDayMs + dayMs, maxLocalDayMs)
        if (nextLocalDay === undefined) break
        const safeJump = nextLocalDay - 48 * hourMs
        if (safeJump > windowEnd) {
          cursor = Math.min(safeJump, endMs)
          continue
        }
      }
      cursor = windowEnd
      continue
    }

    for (let hourStart = cursor; hourStart < windowEnd && results.length < limit; hourStart += hourMs) {
      const hourEnd = Math.min(hourStart + hourMs, windowEnd)
      const hourOffsetStart = getOffset(hourStart)
      const hourOffsetPrev = getOffset(hourStart - dayMs)
      const hourOffsetEnd = getOffset(hourEnd)
      if (hourOffsetStart === hourOffsetPrev && hourOffsetStart === hourOffsetEnd) {
        emitConstantOffsetWindow(compiled, hourStart, hourEnd, hourOffsetStart, results, limit)
      }
      else {
        for (let time = hourStart; time < hourEnd && results.length < limit; time += minuteMs) {
          const candidate = new Date(time)
          if (isScheduleDueCompiled(compiled, timeZone, candidate)) results.push(candidate)
        }
      }
    }
    cursor = windowEnd
  }

  return results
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
    if (!matchesLocalDay(compiled, dayMsCursor)) continue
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

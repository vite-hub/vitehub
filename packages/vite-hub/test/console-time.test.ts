import { describe, expect, it } from "vitest"

import { consoleClockTime, consoleDateTime, consoleRelativeTime, dayLabel, exactTimestamps, recentTimestamp } from "../src/console/runtime/client/format.ts"

it("switches between relative times and UTC dates as session rows change", () => {
  const now = Date.parse("2026-10-06T12:00:00Z")
  expect(consoleRelativeTime("2026-10-06T11:59:00Z", now)).toEqual({ label: "1 minute ago", short: "1m" })
  expect(consoleRelativeTime("2026-10-05T00:05:00Z", now)).toEqual({ label: "Oct 5, 2026, 12:05 AM", short: "Oct 5" })
  expect(consoleRelativeTime("2026-10-06T09:00:00Z", now)).toEqual({ label: "3 hours ago", short: "3h" })
  expect(consoleRelativeTime("2026-10-06T12:00:01Z", now)).toBeUndefined()
  expect(consoleRelativeTime("invalid", now)).toBeUndefined()
})

describe("recentTimestamp", () => {
  const now = Date.parse("2026-10-06T12:00:00.000Z")

  it("uses relative labels within one day and a UTC date after that", () => {
    expect(recentTimestamp("2026-10-06T11:59:30.000Z", now)).toBe("now")
    expect(recentTimestamp("2026-10-06T11:55:00.000Z", now)).toBe("5m ago")
    expect(recentTimestamp("2026-10-06T09:00:00.000Z", now)).toBe("3h ago")
    expect(recentTimestamp("2026-08-30T15:42:31.000Z", now)).toBe("Aug 30")
  })

  it("counts the first minute in seconds for a save status", () => {
    expect(recentTimestamp("2026-10-06T11:59:58.000Z", now, { seconds: true })).toBe("now")
    expect(recentTimestamp("2026-10-06T11:59:55.000Z", now, { seconds: true })).toBe("5s ago")
    expect(recentTimestamp("2026-10-06T11:59:30.000Z", now, { seconds: true })).toBe("30s ago")
    expect(recentTimestamp("2026-10-06T11:55:00.000Z", now, { seconds: true })).toBe("5m ago")
  })

  it("treats future timestamps as now and rejects invalid values", () => {
    expect(recentTimestamp("2026-10-06T12:05:00.000Z", now)).toBe("now")
    expect(recentTimestamp("not a date", now)).toBeUndefined()
  })
})

describe("dayLabel and exactTimestamps", () => {
  const now = Date.parse("2026-10-06T12:00:00.000Z")

  it("names days relative to now in the given time zone", () => {
    expect(dayLabel("2026-10-06T00:30:00.000Z", now, "UTC")).toBe("Today")
    expect(dayLabel("2026-10-05T23:30:00.000Z", now, "UTC")).toBe("Yesterday")
    const dstNow = Date.parse("2026-03-09T04:30:00.000Z")
    expect(dayLabel("2026-03-08T12:00:00.000Z", dstNow, "America/New_York")).toBe("Yesterday")
    expect(dayLabel("2026-10-05T23:30:00.000Z", now, "Europe/Madrid")).toBe("Today")
    expect(dayLabel("2026-09-28T10:00:00.000Z", now, "UTC")).toBe("Sep 28")
    expect(dayLabel("2025-09-28T10:00:00.000Z", now, "UTC")).toBe("Sep 28, 2025")
    expect(dayLabel("nope", now, "UTC")).toBeUndefined()
  })

  it("shows the exact time in UTC and in the viewer zone", () => {
    expect(exactTimestamps("2026-10-06T09:05:03.000Z", "Europe/Madrid")).toEqual({
      local: "Oct 6, 2026, 11:05:03 GMT+2",
      utc: "Oct 6, 2026, 09:05:03 UTC",
    })
    expect(exactTimestamps("nope")).toBeUndefined()
  })
})

describe("consoleDateTime", () => {
  it("formats dates in English whatever the browser language", () => {
    expect(consoleDateTime("2026-10-25T11:30:00.000Z")).toMatch(/^[A-Z][a-z]{2} \d{1,2}, \d{4}, \d{1,2}:\d{2}\s[AP]M$/)
    expect(consoleDateTime(Date.parse("2026-10-25T11:30:00.000Z"))).toBe(consoleDateTime("2026-10-25T11:30:00.000Z"))
  })

  it("returns an invalid timestamp unchanged", () => {
    expect(consoleDateTime("nope")).toBe("nope")
  })
})

describe("consoleClockTime", () => {
  it("shows a log time in the viewer's zone with milliseconds, not the UTC digits of the timestamp", () => {
    expect(consoleClockTime("2026-10-28T14:33:59.120Z", "America/New_York")).toBe("10:33:59.120")
    expect(consoleClockTime("2026-10-28T14:33:59.120Z", "Asia/Tokyo")).toBe("23:33:59.120")
    expect(consoleClockTime("2026-10-28T00:05:00.000Z", "UTC")).toBe("00:05:00.000")
  })

  it("returns an invalid timestamp as it is", () => {
    expect(consoleClockTime("nope")).toBe("nope")
  })
})

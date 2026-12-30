import { afterEach, describe, expect, it, vi } from "vitest"

import { defineSchedule, useSchedule } from "../src/index.ts"
import { isScheduleDue, nextScheduleOccurrences } from "../src/runtime/due.ts"
import { registerProcessScheduleDefinitions, resetScheduleRuntime, setHostScheduleInventory, setScheduleRuntimeRegistry } from "../src/runtime/state.ts"

afterEach(() => {
  resetScheduleRuntime()
})

describe("useSchedule(name).nextOccurrences()", () => {
  it.each(["process", "host"])("uses effective %s timing without loading the declared timing", async (runtime) => {
    const loadCleanup = vi.fn(async () => ({ default: defineSchedule({ cron: "0 4 * * *", timeZone: "Europe/Madrid", run: () => {} }) }))
    setScheduleRuntimeRegistry({ cleanup: loadCleanup })
    const cleanup = { cron: "0 0 * * *", timeZone: "UTC" }
    if (runtime === "process") registerProcessScheduleDefinitions(new Map([["cleanup", cleanup]]))
    else setHostScheduleInventory({ timings: { cleanup } })

    expect(await useSchedule("cleanup").nextOccurrences({ from: "2026-07-15T00:00:00Z", limit: 1 }))
      .toEqual([undefined, [new Date("2026-07-16T00:00:00Z")]])
    expect(loadCleanup).not.toHaveBeenCalled()
  })

  it("advances UTC days without remapping years below 100", () => {
    const expected = new Date("0099-01-02T00:00:00Z")
    const record = { cron: "0 0 2 1 *", id: "early-year" }
    expect(isScheduleDue(record, expected)).toBe(true)
    expect(nextScheduleOccurrences(record, new Date("0099-01-01T00:00:00Z"), 1)).toEqual([expected])
  })

  it("computes upcoming UTC occurrences strictly after from", async () => {
    setScheduleRuntimeRegistry({
      hourly: async () => ({ default: defineSchedule({ cron: "15 * * * *", run: () => {} }) }),
    })

    const [error, occurrences] = await useSchedule("hourly").nextOccurrences({
      from: "2026-07-15T08:15:00Z",
      limit: 3,
    })

    expect(error).toBeUndefined()
    expect(occurrences?.map(date => date.toISOString())).toEqual([
      "2026-07-15T09:15:00.000Z",
      "2026-07-15T10:15:00.000Z",
      "2026-07-15T11:15:00.000Z",
    ])
  })

  it("matches dispatch DST spring-forward and fall-back rules in IANA time zones", async () => {
    setScheduleRuntimeRegistry({
      madridDaily: async () => ({ default: defineSchedule({ cron: "0 8 * * *", run: () => {}, timeZone: "Europe/Madrid" }) }),
      madridSkipped: async () => ({ default: defineSchedule({ cron: "30 2 * * *", run: () => {}, timeZone: "Europe/Madrid" }) }),
      madridHourly: async () => ({ default: defineSchedule({ cron: "30 * * * *", run: () => {}, timeZone: "Europe/Madrid" }) }),
      nyWeekdays: async () => ({ default: defineSchedule({ cron: "0 9 * * 1-5", run: () => {}, timeZone: "America/New_York" }) }),
      lordHowe: async () => ({ default: defineSchedule({ cron: "15 2 * * *", run: () => {}, timeZone: "Australia/Lord_Howe" }) }),
      kathmandu: async () => ({ default: defineSchedule({ cron: "0 9 * * *", run: () => {}, timeZone: "Asia/Kathmandu" }) }),
    })

    const [, springDaily] = await useSchedule("madridDaily").nextOccurrences({ from: "2026-03-28T06:00:00Z", limit: 3 })
    expect(springDaily?.map(date => date.toISOString())).toEqual([
      "2026-03-28T07:00:00.000Z",
      "2026-03-29T06:00:00.000Z",
      "2026-03-30T06:00:00.000Z",
    ])

    const [, springSkipped] = await useSchedule("madridSkipped").nextOccurrences({ from: "2026-03-28T01:30:00Z", limit: 3 })
    expect(springSkipped?.map(date => date.toISOString())).toEqual([
      "2026-03-29T01:30:00.000Z",
      "2026-03-30T00:30:00.000Z",
      "2026-03-31T00:30:00.000Z",
    ])

    const [, fallBackFixed] = await useSchedule("madridSkipped").nextOccurrences({ from: "2026-10-24T00:30:00Z", limit: 3 })
    expect(fallBackFixed?.map(date => date.toISOString())).toEqual([
      "2026-10-25T00:30:00.000Z",
      "2026-10-26T01:30:00.000Z",
      "2026-10-27T01:30:00.000Z",
    ])

    const [, fallBackWildcard] = await useSchedule("madridHourly").nextOccurrences({ from: "2026-10-25T00:00:00Z", limit: 3 })
    expect(fallBackWildcard?.map(date => date.toISOString())).toEqual([
      "2026-10-25T00:30:00.000Z",
      "2026-10-25T01:30:00.000Z",
      "2026-10-25T02:30:00.000Z",
    ])

    const [, ny] = await useSchedule("nyWeekdays").nextOccurrences({ from: "2026-03-06T00:00:00Z", limit: 2 })
    expect(ny?.map(date => date.toISOString())).toEqual([
      "2026-03-06T14:00:00.000Z",
      "2026-03-09T13:00:00.000Z",
    ])

    const [, lordHowe] = await useSchedule("lordHowe").nextOccurrences({ from: "2026-10-03T12:00:00Z", limit: 2 })
    expect(lordHowe?.map(date => date.toISOString())).toEqual([
      "2026-10-03T15:45:00.000Z",
      "2026-10-04T15:15:00.000Z",
    ])

    const [, kathmandu] = await useSchedule("kathmandu").nextOccurrences({ from: "2026-01-15T00:00:00Z", limit: 2 })
    expect(kathmandu?.map(date => date.toISOString())).toEqual([
      "2026-01-15T03:15:00.000Z",
      "2026-01-16T03:15:00.000Z",
    ])
  })

  it("handles leap-day schedules, impossible dates, and non-cron definitions", async () => {
    setScheduleRuntimeRegistry({
      impossible: async () => ({ default: defineSchedule({ cron: "0 0 31 2 *", run: () => {} }) }),
      leapDay: async () => ({ default: defineSchedule({ cron: "0 8 29 2 *", run: () => {} }) }),
      reminder: async () => ({ default: defineSchedule({ run: () => {} }) }),
    })

    const [, leap] = await useSchedule("leapDay").nextOccurrences({ from: "2026-01-01T00:00:00Z", limit: 2 })
    expect(leap?.map(date => date.toISOString())).toEqual([
      "2028-02-29T08:00:00.000Z",
      "2032-02-29T08:00:00.000Z",
    ])

    expect(await useSchedule("impossible").nextOccurrences({ from: "2026-01-01T00:00:00Z", limit: 5 })).toEqual([undefined, []])
    expect(await useSchedule("reminder").nextOccurrences({ from: "2026-01-01T00:00:00Z", limit: 5 })).toEqual([undefined, []])
  })

  it("enforces limit bounds, default limit, valid from, and missing definitions", async () => {
    setScheduleRuntimeRegistry({
      everyMinute: async () => ({ default: defineSchedule({ cron: "* * * * *", run: () => {} }) }),
    })

    const [, defaultResult] = await useSchedule("everyMinute").nextOccurrences({ from: new Date("2026-07-15T00:00:00Z") })
    expect(defaultResult).toHaveLength(10)

    const [, maxResult] = await useSchedule("everyMinute").nextOccurrences({ from: new Date("2026-07-15T00:00:00Z"), limit: 100 })
    expect(maxResult).toHaveLength(100)

    for (const invalidLimit of [0, -1, 1.5, 101, Number.NaN]) {
      expect((await useSchedule("everyMinute").nextOccurrences({ limit: invalidLimit }))[0]?.code).toBe("SCHEDULE_INVALID_OPTIONS")
    }

    expect((await useSchedule("everyMinute").nextOccurrences({ from: "2026-07-15" }))[0]?.code).toBe("SCHEDULE_INVALID_SCHEDULED_AT")
    expect((await useSchedule("missing").nextOccurrences({ from: "2026-07-15T00:00:00Z" }))[0]?.code).toBe("SCHEDULE_DEFINITION_NOT_FOUND")
  })

  it("only emits instants where isScheduleDue is true", () => {
    const record = { cron: "30 2 * * *", id: "madrid", timeZone: "Europe/Madrid" }
    const occurrences = nextScheduleOccurrences(record, new Date("2026-03-20T00:00:00Z"), 20)
    expect(occurrences).toHaveLength(20)
    for (const instant of occurrences) {
      expect(isScheduleDue(record, instant)).toBe(true)
    }
  })

  it("stops at the last representable minute even when the next matching day overflows", () => {
    const last = new Date(8_640_000_000_000_000)
    for (const timeZone of ["UTC", "Etc/UTC", "Pacific/Kiritimati"]) {
      const monday = { cron: "0 0 * * 1", id: "monday", timeZone }
      expect(nextScheduleOccurrences(monday, last, 1)).toEqual([])
      const before = new Date(last.getTime() - 60_000)
      expect(nextScheduleOccurrences(monday, before, 1)).toEqual([])
      expect(nextScheduleOccurrences({ ...monday, cron: "* * * * *" }, before, 2)).toEqual([last])
    }
  })

  it("handles extreme offsets, OR day-of-month/weekday crons, and historical rollbacks when jumping dates", () => {
    const kiritimati = { cron: "0 0 1 1 *", id: "kiritimati", timeZone: "Pacific/Kiritimati" }
    expect(nextScheduleOccurrences(kiritimati, new Date("2026-01-01T00:00:00Z"), 2).map(date => date.toISOString())).toEqual([
      "2026-12-31T10:00:00.000Z",
      "2027-12-31T10:00:00.000Z",
    ])

    const pagoPago = { cron: "0 0 1 1 *", id: "pago-pago", timeZone: "Pacific/Pago_Pago" }
    expect(nextScheduleOccurrences(pagoPago, new Date("2026-01-01T00:00:00Z"), 2).map(date => date.toISOString())).toEqual([
      "2026-01-01T11:00:00.000Z",
      "2027-01-01T11:00:00.000Z",
    ])

    const orFebMonday = { cron: "0 0 31 2 1", id: "or-feb-mon", timeZone: "Europe/Madrid" }
    const orOccurrences = nextScheduleOccurrences(orFebMonday, new Date("2026-01-01T00:00:00Z"), 4)
    expect(orOccurrences.map(date => date.toISOString())).toEqual([
      "2026-02-01T23:00:00.000Z",
      "2026-02-08T23:00:00.000Z",
      "2026-02-15T23:00:00.000Z",
      "2026-02-22T23:00:00.000Z",
    ])
    for (const instant of orOccurrences) expect(isScheduleDue(orFebMonday, instant)).toBe(true)

    const kwajalein = { cron: "30 1 * * *", id: "kwajalein", timeZone: "Kwajalein" }
    const kwajaleinOccurrences = nextScheduleOccurrences(kwajalein, new Date("1969-09-29T00:00:00Z"), 4)
    expect(kwajaleinOccurrences.map(date => date.toISOString())).toEqual([
      "1969-09-29T14:30:00.000Z",
      "1969-10-01T13:30:00.000Z",
      "1969-10-02T13:30:00.000Z",
      "1969-10-03T13:30:00.000Z",
    ])
    for (const instant of kwajaleinOccurrences) expect(isScheduleDue(kwajalein, instant)).toBe(true)

    const unalignedLordHowe = { cron: "15 2 * * *", id: "lord-howe-unaligned", timeZone: "Australia/Lord_Howe" }
    expect(nextScheduleOccurrences(unalignedLordHowe, new Date("2026-10-03T15:10:00Z"), 2).map(date => date.toISOString())).toEqual([
      "2026-10-03T15:45:00.000Z",
      "2026-10-04T15:15:00.000Z",
    ])
  })

  it.each([
    { cron: "30 2 * * *", from: "2026-03-07T00:00:00Z", hours: 72, timeZone: "America/New_York" },
    { cron: "30 1 * * *", from: "2026-10-31T00:00:00Z", hours: 72, timeZone: "America/New_York" },
    { cron: "30 * * * *", from: "2026-11-01T03:00:00Z", hours: 6, timeZone: "America/New_York" },
    { cron: "30 2 * * *", from: "2026-03-28T23:00:00Z", hours: 48, timeZone: "Europe/Madrid" },
    { cron: "30 2,3 * * *", from: "2026-03-29T00:00:00Z", hours: 6, timeZone: "Europe/Madrid" },
    { cron: "30 2 * * *", from: "2026-03-29T01:10:00Z", hours: 48, timeZone: "Europe/Madrid" },
    { cron: "30 2 * * *", from: "2026-10-24T22:00:00Z", hours: 48, timeZone: "Europe/Madrid" },
    { cron: "15,45 * * * *", from: "2026-10-24T23:00:00Z", hours: 6, timeZone: "Europe/Madrid" },
    { cron: "0 0 * * *", from: "2026-03-07T00:00:00Z", hours: 72, timeZone: "America/Havana" },
    { cron: "30 0 * * *", from: "2026-03-07T00:00:00Z", hours: 72, timeZone: "America/Havana" },
    { cron: "30 0 * * *", from: "2026-10-31T00:00:00Z", hours: 72, timeZone: "America/Havana" },
    { cron: "15 9 * * 1-5", from: "2026-03-06T00:00:00Z", hours: 120, timeZone: "Asia/Kolkata" },
    { cron: "0 3 * * *", from: "2026-04-04T00:00:00Z", hours: 72, timeZone: "Pacific/Chatham" },
    { cron: "0 3 * * *", from: "2026-09-26T00:00:00Z", hours: 72, timeZone: "Pacific/Chatham" },
    { cron: "15 2 * * *", from: "2026-10-03T12:00:00Z", hours: 48, timeZone: "Australia/Lord_Howe" },
    { cron: "45 1 * * *", from: "2026-04-04T12:00:00Z", hours: 48, timeZone: "Australia/Lord_Howe" },
    { cron: "30 1 * * *", from: "1969-09-30T11:00:00Z", hours: 48, timeZone: "Kwajalein" },
    { cron: "0 9 15 * 1", from: "2026-03-07T00:00:00Z", hours: 240, timeZone: "Europe/Madrid" },
  ])("matches brute-force isScheduleDue for $cron in $timeZone from $from", ({ cron, from, hours, timeZone }) => {
    const record = { cron, id: "diff", timeZone }
    const startMs = Date.parse(from)
    const endMs = startMs + hours * 60 * 60_000
    const expected: string[] = []
    for (let time = startMs + 60_000; time < endMs; time += 60_000) {
      const candidate = new Date(time)
      if (isScheduleDue(record, candidate)) expected.push(candidate.toISOString())
    }
    const actual = nextScheduleOccurrences(record, new Date(startMs), expected.length + 5)
      .filter(date => date.getTime() < endMs)
      .map(date => date.toISOString())
    expect(actual).toEqual(expected)
  })
})

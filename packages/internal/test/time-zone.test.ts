import { afterEach, expect, it, vi } from "vitest"

import { isIanaTimeZone } from "../src/runtime/time-zone.ts"

afterEach(() => {
  vi.restoreAllMocks()
})

it("reuses only successful checks of the same time zone", () => {
  const format = vi.spyOn(Intl, "DateTimeFormat")
  for (const zone of ["UTC", "Europe/Madrid", "US/Eastern", "Japan"]) {
    expect(isIanaTimeZone(zone)).toBe(true)
    expect(isIanaTimeZone(zone)).toBe(true)
  }
  expect(format).toHaveBeenCalledTimes(4)
  for (const zone of [null, 1, "", "PST", "+01:00", "utc"]) {
    expect(isIanaTimeZone(zone)).toBe(false)
  }
  expect(format).toHaveBeenCalledTimes(4)
  expect(isIanaTimeZone("Europe/Atlantis")).toBe(false)
  expect(isIanaTimeZone("Europe/Atlantis")).toBe(false)
  expect(format).toHaveBeenCalledTimes(6)
})

it("keeps all supported zones and evicts the oldest spelling past 512 entries", async () => {
  vi.resetModules()
  const { isIanaTimeZone } = await import("../src/runtime/time-zone.ts")
  const zones = Intl.supportedValuesOf("timeZone")
  for (const zone of zones) expect(isIanaTimeZone(zone)).toBe(true)
  const format = vi.spyOn(Intl, "DateTimeFormat")
  for (const zone of zones) expect(isIanaTimeZone(zone)).toBe(true)
  expect(format).not.toHaveBeenCalled()

  const variants = zones.filter(zone => zone.includes("/")).map(zone => zone.toLowerCase())
  for (const zone of variants.slice(0, 513 - zones.length)) expect(isIanaTimeZone(zone)).toBe(true)
  format.mockClear()
  expect(isIanaTimeZone(zones.at(-1))).toBe(true)
  expect(isIanaTimeZone(zones[0])).toBe(true)
  expect(format).toHaveBeenCalledExactlyOnceWith("en-US", { timeZone: zones[0] })
})

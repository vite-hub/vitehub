import { describe, expect, it } from "vitest"

import { defineSchedule } from "../src/definition.ts"

describe("defineSchedule", () => {
  it("creates a cron Schedule Definition", () => {
    const handler = () => "ok"

    expect(defineSchedule({ cron: "0 9 * * *", run: handler })).toEqual({
      cron: "0 9 * * *",
      run: handler,
    })
  })

  it("keeps the options of the object form", () => {
    const handler = () => "ok"
    expect(defineSchedule({ cron: "0 9 * * *", run: handler })).toEqual({ cron: "0 9 * * *", run: handler })
    expect(defineSchedule({ cron: "0 9 * * *", manual: true, run: handler }))
      .toEqual({ cron: "0 9 * * *", run: handler, options: { manual: true } })
    expect(() => defineSchedule({ cron: "0 9 * * *", manual: "yes", run: handler } as never)).toThrow(/manual must be a boolean/)
  })

  it("keeps retries and timeout, and refuses a number duration", () => {
    const run = () => "ok"
    expect(defineSchedule({ cron: "0 9 * * *", retries: { delay: "30s", limit: 2 }, run, timeout: "5m" }))
      .toEqual({ cron: "0 9 * * *", retries: { delay: "30s", limit: 2 }, run, timeout: "5m" })
    expect(() => defineSchedule({ cron: "0 9 * * *", run, timeout: 5000 } as never)).toThrow(expect.objectContaining({ code: "RUNTIME_DURATION_INVALID" }))
    expect(() => defineSchedule({ cron: "0 9 * * *", retries: { delay: 1000 }, run } as never)).toThrow(expect.objectContaining({ code: "RUNTIME_DURATION_INVALID" }))
    expect(() => defineSchedule({ cron: "0 9 * * *", retries: { limit: -1 }, run })).toThrow(expect.objectContaining({ code: "RUNTIME_RETRIES_INVALID" }))
    expect(() => defineSchedule({ cron: "0 9 * * *", run, timeout: "0s" })).toThrow(/timeout/)
  })

  it("rejects invalid definition inputs", () => {
    expect(() => defineSchedule(undefined as never)).toThrow(/expects an object/)
    expect(() => defineSchedule({ cron: "", run: () => {} })).toThrow(/cron string/)
    expect(() => defineSchedule({ cron: "0 9 * *", run: () => {} })).toThrow(/five-field cron expression/)
    expect(() => defineSchedule({ cron: " 0 9 * * *", run: () => {} })).toThrow(/cron string/)
    expect(() => defineSchedule({ cron: "0 9 * * *", run: "run" as never })).toThrow(/requires a `run` function/)
    expect(() => defineSchedule({ cron: "0 9 * * *", run: () => {}, id: "daily" } as never)).toThrow(/does not support the "id" option/)
    const input = { run: () => {}, "": true, typo: true }
    expect(() => defineSchedule(input)).toThrow(/does not support the "" option/)
    expect(() => defineSchedule({ allowRuntimeSchedules: true, cron: "0 9 * * *", run: () => {} } as never)).toThrow(/does not support the "allowRuntimeSchedules" option/)
  })

  it("keeps a declared IANA time zone", () => {
    const handler = () => "ok"
    expect(defineSchedule({ cron: "0 8 * * *", run: handler, timeZone: "Europe/Madrid" })).toEqual({ cron: "0 8 * * *", run: handler, timeZone: "Europe/Madrid" })
    expect(defineSchedule({ cron: "0 8 * * *", manual: true, timeZone: "Europe/Madrid", run: handler }))
      .toEqual({ cron: "0 8 * * *", run: handler, options: { manual: true }, timeZone: "Europe/Madrid" })
    expect(defineSchedule({ cron: "0 8 * * *", run: handler, timeZone: "UTC" })).toEqual({ cron: "0 8 * * *", run: handler, timeZone: "UTC" })
  })

  it("rejects a time zone that is not an IANA name", () => {
    for (const timeZone of ["PST", "Europe/Atlantis", "", " Europe/Madrid", 1]) {
      expect(() => defineSchedule({ cron: "0 8 * * *", run: () => {}, timeZone } as never)).toThrow(/timeZone must be an IANA time zone/)
    }
    expect(() => defineSchedule({ cron: "0 8 * * *", timeZone: "PST", run: () => {} })).toThrow(/timeZone must be an IANA time zone/)
  })

  it("rejects fields and options inherited from a prototype", () => {
    expect(() => defineSchedule(Object.create({ cron: "0 9 * * *", run: () => "inherited" }))).toThrow(/expects an object with `run`/)
    const inheritedOption = Object.assign(Object.create({ manual: true }), { cron: "0 9 * * *", run: () => "ok" })
    expect(() => defineSchedule(inheritedOption)).toThrow(/inherited.*manual|does not support.*manual/)
  })
})

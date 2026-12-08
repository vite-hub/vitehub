import { describe, expect, it } from "vitest"

import { defineSchedule } from "../src/definition.ts"

describe("Schedule definition property ownership", () => {
  it("rejects required fields inherited from a prototype", () => {
    const inherited = Object.create({
      cron: "0 9 * * *",
      run: () => "inherited",
    })

    expect(() => defineSchedule(inherited)).toThrow(/expects an object with `run`/)
  })

  it("rejects options inherited from a prototype", () => {
    const inherited = Object.assign(Object.create({ manual: true }), {
      cron: "0 9 * * *",
      run: () => "ok",
    })

    expect(() => defineSchedule(inherited)).toThrow(/inherited.*manual|does not support.*manual/)
  })
})

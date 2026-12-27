import { deepStrictEqual } from "node:assert"
import { parseCronExpression as reference } from "cron-schedule"
import { expect, it } from "vitest"

import { parseCronExpression as parse } from "../src/index.ts"

function compare(expression: string) {
  const { minutes, hours, days, months, weekdays } = reference(expression)
  deepStrictEqual(parse(expression), { minutes, hours, days, months, weekdays }, expression)
}

it("returns the calendar fields used by Schedule", () => {
  expect(parse("0,45,15,0  9-17/4 1,31 JAN-Mar,dec Fri-Sun")).toEqual({
    minutes: [0, 15, 45],
    hours: [9, 13, 17],
    days: [1, 31],
    months: [0, 1, 2, 11],
    weekdays: [0, 5, 6],
  })
})

it("matches cron-schedule across combinations of five fields", () => {
  for (const minute of ["*", "0", "59", "*/15", "01-59/3", "55,1-7,1"]) {
    for (const hour of ["*", "00", "23", "8-18/2", "1,3,7,23"]) {
      for (const day of ["*", "1", "29", "*/3", "1,15,31"]) {
        for (const month of ["*", "2", "12", "*/2", "JAN-dec/3", "jun,9,Aug"]) {
          for (const weekday of ["*", "0,7,sun", "*/2", "1-5", "SUN-SUN", "7-2", "sun-sat/3", "Fri-7", "mon,*,6"]) {
            compare(`${minute} ${hour} ${day} ${month} ${weekday}`)
          }
        }
      }
    }
  }
})

it("keeps every result independent", () => {
  const result = parse("* * * * *")
  for (const values of Object.values(result)) values.length = 0
  compare("* * * * *")
})

it.each([
  "60 * * * *", "0 24 * * *", "0 0 0 * *", "0 0 32 * *", "0 0 * 0 *", "0 0 * 13 *",
  "0 0 * * 8", "0 0 * * Fri-mon", "*/0 * * * *", "0,,3 * * * *", "0 0 * foo *", "0 0 * * ?",
])("rejects invalid fields like cron-schedule in %s", expression => {
  expect(() => reference(expression)).toThrow()
  expect(() => parse(expression)).toThrow()
})

it.each([
  ["5x * * * *", SyntaxError],
  ["* * * *", SyntaxError],
  ["60 * * * *", RangeError],
  ["*/0 * * * *", RangeError],
] as const)("explains how to correct %s", (expression, errorType) => {
  const parseInvalid = () => parse(expression)
  expect(parseInvalid).toThrow(errorType)
  expect(parseInvalid).toThrow(expect.objectContaining({
    code: "CRON_INVALID_EXPRESSION",
    why: expect.any(String),
    fix: expect.stringContaining("five space-separated fields"),
  }))
})

it("keeps the Schedule diagnostic for an unsupported last day", () => {
  expect(() => parse("59 23 L * *")).toThrow("Failed to parse L: L is NaN.")
})

it.each([
  "0/15 * * * *", "5x * * * *", "1.9 * * * *", "0 0 * * 1#2", "0 0 1W * *",
  "1-5/2x * * * *", "0 9 * * 1-", "1-2-3 * * * *", "+5 * * * *",
])("rejects partial numbers that cron-schedule silently truncates in %s", expression => {
  expect(() => reference(expression)).not.toThrow()
  expect(() => parse(expression)).toThrow()
})

it.each(["", "@daily", "* * * *", "* * * * * *", " * * * * *", "* * * * * ", "0\t0 * * *", "* * * * *\n"])(
  "requires exactly five space-separated fields in %s",
  expression => expect(() => parse(expression)).toThrow(),
)

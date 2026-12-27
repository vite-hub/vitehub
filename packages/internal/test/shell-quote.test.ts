import { execFileSync } from "node:child_process"

import { expect, it } from "vitest"

import { shellArgument, shellQuote } from "../src/shell-quote.ts"

const values = ["", "plain", "two words", "it's", "''", "'", "$HOME `id` $(id)", "a\"b\\c", "line\nbreak\n", "*?[a]", "~", "#x", "a;b&c|d>e", "!x", "-rf", "{a,b}", "客户"]

it("passes every value to a POSIX shell unchanged, also through a nested shell", () => {
  for (const quote of [shellQuote, shellArgument]) {
    const script = `printf '%s\\0' ${values.map(quote).join(" ")}`
    for (const command of [script, `sh -c ${quote(script)}`]) {
      expect(execFileSync("sh", ["-c", command], { encoding: "utf8" }).split("\0").slice(0, -1)).toEqual(values)
    }
  }
})

it("leaves a value without special characters unquoted only in an argument", () => {
  expect(shellQuote("--name=a/b:c@1")).toBe("'--name=a/b:c@1'")
  expect(shellArgument("--name=a/b:c@1")).toBe("--name=a/b:c@1")
  expect(shellArgument("it's")).toBe("'it'\\''s'")
  expect(shellArgument("")).toBe("''")
})

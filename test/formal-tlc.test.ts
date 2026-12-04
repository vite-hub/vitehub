import { spawnSync } from "node:child_process"
import { describe, expect, it } from "vitest"

import { parse } from "../scripts/formal/parse.mjs"

const warning = [
  "Warning: The variable lastClaim was changed while it is specified as UNCHANGED at",
  "line 236, col 44 to line 236, col 52 of module InvocationClaims",
  "Model checking completed. No error has been found.",
  "5206104 states generated, 1225000 distinct states found, 0 states left on queue.",
].join("\n")

describe("tlc runner", () => {
  it("fails when TLC warns that an UNCHANGED variable changed", () => {
    expect(parse(warning, 0).result).toBe("failed: lastClaim changed while specified as UNCHANGED")
  })

  it("names each variable once when TLC repeats the warning", () => {
    const repeated = [
      ...warning.split("\n").slice(0, 2),
      "(Use the -nowarning option to disable this warning.)",
      ...warning.split("\n").slice(0, 2),
      "Warning: The variable leases was changed while it is specified as UNCHANGED at",
      "line 257, col 44 to line 257, col 52 of module InvocationClaims",
      ...warning.split("\n").slice(2),
    ].join("\n")
    expect(parse(repeated, 0).result).toBe("failed: lastClaim, leases changed while specified as UNCHANGED")
  })

  it("holds when TLC finds no error and no warning", () => {
    expect(parse(warning.split("\n").slice(2).join("\n"), 0).result).toBe("holds")
  })

  const java = spawnSync("java", ["-version"]).status === 0
  it.skipIf(!java)("exits with 1 on a fixture spec that triggers the warning", () => {
    const run = spawnSync("node", ["scripts/formal/tlc.mjs", "scripts/formal/fixtures/ChangedUnchanged.tla"], { encoding: "utf8" })
    expect(run.status).toBe(1)
    expect(run.stderr).toContain("TLC warning, y changed while specified as UNCHANGED")
    expect(run.stdout).toContain("failed: y changed while specified as UNCHANGED")
  }, 120_000)
})

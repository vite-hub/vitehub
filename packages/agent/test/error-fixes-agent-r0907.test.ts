import { expect, it } from "vitest"

import { access } from "../src/capabilities/access.ts"

import { browser } from "../src/capabilities/browser.ts"

import { diagnostics } from "../src/capabilities/diagnostics.ts"

import { fetch } from "../src/capabilities/fetch.ts"

it("reports access() without an access surface with a code and a fix", () => {
  expect(() => access({} as never)).toThrow(expect.objectContaining({
    code: "AGENT_R0016",
    fix: expect.stringContaining("Pass chat, workspace, or both to access()"),
  }))
})

it("reports a browser() runtime that does not exist with a code and a fix", () => {
  expect(() => browser({ runtime: "remote" as never })).toThrow(expect.objectContaining({
    code: "AGENT_R0025",
    fix: expect.stringContaining("browser({ runtime })"),
  }))
})

it("reports a diagnostics() interval longer than its heartbeat with a code and a fix", () => {
  expect(() => diagnostics({ heartbeat: 1_000, interval: 5_000 })).toThrow(expect.objectContaining({
    code: "AGENT_R0030",
    fix: expect.stringContaining("diagnostics({ heartbeat })"),
  }))
})

it("reports fetch() without tools with a code and a fix", () => {
  expect(() => fetch({ tools: {} })).toThrow(expect.objectContaining({
    code: "AGENT_R0050",
    fix: expect.stringContaining("fetch({ tools })"),
  }))
})

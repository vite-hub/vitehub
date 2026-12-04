import { expect, it } from "vitest"

import { isAgentTypeDiagnostic } from "../src/agent-diagnostics.ts"
import { normalizeAgentOptions } from "../src/config.ts"

import { codexDriver, defineAgent } from "../src/index.ts"

import { resolveAgentInvocationsSetting } from "../src/invocations/app.ts"

it("reports options on an Agent without configure with a code and a fix", () => {
  const error = (() => {
    try { defineAgent({ options: {}, driver: codexDriver() } as never) }
    catch (caught) { return caught }
  })()
  expect(error).toMatchObject({
    code: "AGENT_PRESET_OPTIONS_WITHOUT_CONFIGURE",
    message: "[vitehub] Agent options require a preset with options and configure.",
    fix: expect.stringContaining("defineAgent({ options, configure })"),
  })
  // A definition error keeps the input-error status that the TypeError had.
  expect(isAgentTypeDiagnostic(error)).toBe(true)
})

it("reports a removed preset option with a code and a fix", () => {
  expect(() => defineAgent({ preset: "notes" } as never)).toThrow(expect.objectContaining({
    code: "AGENT_PRESET_OPTION_UNSUPPORTED",
    fix: expect.stringContaining("defineAgent({ extends: babysitter })"),
  }))
})

it("reports a negative shutdown drain with a code and a fix", () => {
  expect(() => normalizeAgentOptions({ shutdown: { drainMs: -1 } })).toThrow(expect.objectContaining({
    code: "AGENT_DRAIN_MS_INVALID",
    fix: expect.stringContaining("vitehub({ agent: { shutdown: { drainMs } } })"),
  }))
})

it("reports a database option without the database store with a code and a fix", () => {
  expect(() => resolveAgentInvocationsSetting({ store: "memory", database: "default" } as never)).toThrow(expect.objectContaining({
    code: "AGENT_INVOCATIONS_DATABASE_WITHOUT_STORE",
    fix: expect.stringContaining("store: \"database\""),
  }))
})

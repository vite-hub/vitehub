import { expect, it } from "vitest"

import { inputCommands } from "../src/capabilities/input-commands.ts"

import { mcp } from "../src/capabilities/mcp.ts"

import { otlp } from "../src/capabilities/otlp.ts"

import { sandbox } from "../src/capabilities/sandbox.ts"

it("reports an inputCommands() trigger with whitespace with a code and a fix", () => {
  expect(() => inputCommands({ commands: {}, trigger: "/ " })).toThrow(expect.objectContaining({
    code: "AGENT_R0102",
    fix: expect.stringContaining("inputCommands({ trigger })"),
  }))
})

it("reports mcp() without servers with a code and a fix", () => {
  expect(() => mcp({} as never)).toThrow(expect.objectContaining({
    code: "AGENT_R0117",
    fix: expect.stringContaining("mcp({ servers })"),
  }))
})

it("reports an otlp() endpoint that is not http or https with a code and a fix", () => {
  expect(() => otlp({ endpoint: "ftp://otel.example.com" })).toThrow(expect.objectContaining({
    code: "AGENT_R0152",
    fix: expect.stringContaining("otlp({ endpoint })"),
  }))
})

it("reports sandbox() without commands with a code and a fix", () => {
  expect(() => sandbox({ commands: [] })).toThrow(expect.objectContaining({
    code: "AGENT_R0164",
    fix: expect.stringContaining("sandbox({ commands })"),
  }))
})

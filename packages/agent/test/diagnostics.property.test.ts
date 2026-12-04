import fc from "fast-check"
import { describe, expect, it } from "vitest"

import { propertyRuns } from "../../internal/test-utils/property.ts"

import { agentDiagnostics } from "../src/agent-diagnostics.ts"

import { invocationDiagnostics } from "../src/invocation-diagnostics.ts"

import { messageDiagnostics } from "../src/message-diagnostics.ts"

type Create = (options: Record<string, unknown>) => { docs?: string, fix?: string, message: string }

function isCreate(entry: [string, unknown]): entry is [string, Create] {
  return typeof entry[1] === "function" && entry[0] !== "is"
}

const catalog = new Map(Object.entries<unknown>({ ...agentDiagnostics, ...invocationDiagnostics, ...messageDiagnostics }).filter(isCreate))
const withoutFix = new Set(["AGENT_B0017"])
const choices: Record<string, Record<string, string[]>> = {
  AGENT_CHANNELS_FORBIDDEN: { problem: ["conversations", "deliveries", "identity", "participant", "status"] },
  AGENT_CHANNELS_HOST_UNAVAILABLE: { read: ["admission", "durable", "host", "participants", "state", "transcripts"] },
  AGENT_CHANNELS_NOT_FOUND: { problem: ["agent", "channel", "history", "outbound", "unknown"] },
  AGENT_CONVERSATIONS_EXPORT_ARGUMENTS_INVALID: { problem: ["argument", "format", "media", "missing", "option", "value"] },
}

const text = fc.string({ maxLength: 12, minLength: 1 }).filter(value => value.trim() !== "")
const names = ["action", "agent", "agents", "archive", "channel", "channelId", "connection", "cursor", "cursorType", "database", "deliveryId", "detail", "directory", "expected", "flag", "id", "key", "kind", "label", "location", "lock", "message", "method", "name", "need", "option", "path", "phase", "read", "reason", "request", "resolved", "root", "rootDir", "route", "step", "table", "target", "task", "thread", "trigger", "triggerId", "triggers", "value"]
const numbers = ["busyTimeoutMs", "count", "liveBytes", "max", "ms", "next", "status", "waitMs"]
const lists = ["available", "channels", "files", "names", "tables", "unsupported", "volumes"]
const flags = ["allowZero", "ancestors", "arch", "capabilities", "explicit"]

const params = fc.record({
  ...Object.fromEntries(names.map(name => [name, text])),
  ...Object.fromEntries(numbers.map(name => [name, fc.integer({ max: 1000, min: 1 })])),
  ...Object.fromEntries(lists.map(name => [name, fc.array(text, { maxLength: 3, minLength: 1 })])),
  ...Object.fromEntries(flags.map(name => [name, fc.boolean()])),
})

describe("Agent diagnostics properties", () => {
  it("gives each code of the Agent, Invocation client, and message catalogs a message, a fix, and its own docs page, whatever the params (#4496)", () => {
    const codes = [...catalog.keys()].filter(code => !withoutFix.has(code))
    expect(codes.length).toBeGreaterThan(1000)
    fc.assert(fc.property(params, fc.nat(), (input, pick) => {
      const bad = codes.filter((code) => {
        const picked = Object.fromEntries(Object.entries(choices[code] ?? {}).map(([name, list]) => [name, list[pick % list.length]]))
        const error = catalog.get(code)!({ ...input, ...picked })
        return !/\S/.test(error.message) || !/\S/.test(error.fix ?? "") || error.docs !== `https://vitehub.dev/docs/agents/diagnostics/${code.toLowerCase()}`
      })
      expect(bad).toEqual([])
    }), propertyRuns())
  }, 120_000)

  it("gives the codes that relay a provider or steer error a fix and keeps their message (#4536)", () => {
    const relayed = ["AGENT_R0784", "AGENT_R0785", "AGENT_R0786", "AGENT_R0789", "AGENT_R0800", "AGENT_R0856", "AGENT_R0857"]
    fc.assert(fc.property(fc.constantFrom(...relayed), fc.string({ unit: "binary" }), (code, message) => {
      const error = catalog.get(code)!({ message })
      expect(error.message, code).toBe(message)
      expect(error.fix, code).toMatch(/\S/)
    }), propertyRuns())
  })
})

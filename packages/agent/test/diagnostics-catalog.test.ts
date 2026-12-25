import { describe, expect, it } from "vitest"

import { agentDiagnostics } from "../src/agent-diagnostics.ts"

import { invocationDiagnostics } from "../src/invocation-diagnostics.ts"

import { messageDiagnostics } from "../src/message-diagnostics.ts"

type Create = (options: Record<string, unknown>) => { docs?: string, fix?: string, message: string }

function isCreate(entry: [string, unknown]): entry is [string, Create] {
  return typeof entry[1] === "function" && entry[0] !== "is"
}

const catalog = new Map(Object.entries<unknown>({ ...agentDiagnostics, ...invocationDiagnostics, ...messageDiagnostics }).filter(isCreate))
const tables: Record<string, Record<string, unknown[]>> = {
  AGENT_CHANNELS_FORBIDDEN: { problem: ["conversations", "deliveries", "identity", "participant", "status"] },
  AGENT_CHANNELS_HOST_UNAVAILABLE: { read: ["admission", "durable", "host", "participants", "state", "transcripts"] },
  AGENT_CHANNELS_NOT_FOUND: { problem: ["agent", "channel", "history", "outbound", "unknown"] },
  AGENT_CONVERSATIONS_EXPORT_ARGUMENTS_INVALID: { problem: ["argument", "format", "media", "missing", "option", "value"] },
  AGENT_R0726: { message: ["requires a newer version of Codex", "configured model", "spend cap", "rate limit", "unauthorized", "other"] },
  AGENT_CHANNELS_REFUSE_ALL_AUTHORS: { admissionChannel: [undefined, "slack"] },
  AGENT_MODELS_EMULATE_PROVIDER_TOOL_DROPPED: { source: ["gateway", "switch"] },
  AGENT_STATE_URL_NOT_VISIBLE_AT_BUILD: { host: ["aws-lambda", "vercel", "netlify"] },
}


const text = "x"
const names = ["action", "agent", "agents", "archive", "channel", "channelId", "cursor", "cursorType", "database", "deliveryId", "detail", "directory", "expected", "flag", "id", "key", "kind", "label", "location", "lock", "method", "name", "need", "option", "path", "phase", "read", "reason", "request", "resolved", "root", "rootDir", "route", "step", "table", "target", "task", "thread", "trigger", "triggerId", "triggers", "value"]
const numbers = ["busyTimeoutMs", "count", "liveBytes", "max", "ms", "next", "status", "waitMs"]
const lists = ["available", "channels", "files", "missing", "names", "tables", "unsupported", "volumes"]
const flags = ["allowZero", "ancestors", "arch", "capabilities", "explicit"]

const params: Record<string, unknown> = {
  ...Object.fromEntries(names.map(name => [name, text])),
  ...Object.fromEntries(numbers.map(name => [name, 5])),
  ...Object.fromEntries(lists.map(name => [name, [text]])),
  ...Object.fromEntries(flags.map(name => [name, true])),
  admissionChannel: "slack",
  connection: "openai",
  host: "vercel",
  message: "unauthorized",
  source: "gateway",
}

function variants(code: string) {
  return Object.entries(tables[code] ?? {}).reduce<Record<string, unknown>[]>(
    (all, [name, values]) => all.flatMap(base => values.map(value => ({ ...base, [name]: value }))),
    [params],
  )
}

describe("Agent diagnostics catalog", () => {
  it("gives each code of the Agent, Invocation client, and message catalogs a message, a fix, and its own docs page", () => {
    expect(catalog.size).toBeGreaterThan(1000)
    const bad: string[] = []
    for (const [code, create] of catalog) {
      for (const input of variants(code)) {
        const error = create(input)
        const fixed = code === "AGENT_B0017" ? error.fix === undefined : /\S/.test(error.fix ?? "")
        if (!/\S/.test(error.message) || !fixed || error.docs !== `https://vitehub.dev/docs/agents/diagnostics/${code.toLowerCase()}`) bad.push(code)
      }
    }
    expect(bad).toEqual([])
  })

  it("gives the codes that relay a provider or steer error a fix and keeps their message", () => {
    for (const code of ["AGENT_R0784", "AGENT_R0785", "AGENT_R0786", "AGENT_R0789", "AGENT_R0800", "AGENT_R0856", "AGENT_R0857"]) {
      const error = catalog.get(code)!({ message: " relayed\n" })
      expect(error.message, code).toBe(" relayed\n")
      expect(error.fix, code).toMatch(/\S/)
    }
  })
})

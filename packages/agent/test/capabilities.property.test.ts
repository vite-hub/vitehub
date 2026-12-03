import { createRequire } from "node:module"

import fc from "fast-check"
import { createRateLimiter } from "@vite-hub/rate-limit"
import { memoryRateLimitDriver } from "@vite-hub/rate-limit/drivers/memory"
import { describe, expect, it, vi } from "vitest"

import { propertyRuns } from "../../internal/test-utils/property.ts"
import { memory, rateLimit, workspaceJsonlMemoryStore } from "../src/capabilities.ts"
import { resolveAgentCapabilities } from "../src/capability-runtime.ts"
import { defineAgent, defineCapability } from "../src/index.ts"
import { runAgentWithContext } from "../src/internal/agent-run.ts"
import { createMessage } from "../src/messages.ts"
import { createAgentInspectionMetadata } from "../src/workspace-agent.ts"

import type { ReadonlyWorkspaceFacade } from "@vite-hub/workspace"

function runtime(request?: Request, run?: { origin: string, runId: string, threadId: string }) {
  return {
    memo: vi.fn(),
    ...(request ? { request } : {}),
    ...(run ? { run } : {}),
    runtime: "unknown" as const,
    runtimeConfig: {},
    waitUntil: vi.fn(),
  }
}

describe("rateLimit() identity properties", () => {
  const invoker = fc.oneof(
    fc.constant(undefined),
    fc.record({ id: fc.stringMatching(/^[a-z0-9]{1,6}$/), kind: fc.constantFrom("anonymous", "chat", "user", "service") }),
  )
  const ip = fc.option(fc.constantFrom("203.0.113.10", "203.0.113.20", "198.51.100.7"), { nil: undefined })
  const run = fc.option(fc.stringMatching(/^[a-z0-9]{1,6}$/), { nil: undefined })

  it("picks an identified Invoker, else the run thread, else the trusted IP, and never the shared anonymous Invoker (#4245)", async () => {
    await fc.assert(fc.asyncProperty(invoker, run, ip, async (caller, thread, address) => {
      const agent = defineAgent({
        capabilities: [rateLimit({ limiter: createRateLimiter({ driver: memoryRateLimitDriver(), limit: 100, window: "1m" }), trustedIpHeaders: ["cf-connecting-ip"] })],
        driver: { run: context => context.context.get("rate-limit") },
      })
      const request = address ? new Request("https://example.com/api/agent", { headers: { "cf-connecting-ip": address } }) : undefined
      const metadata = thread ? { origin: "slack", runId: `run_${thread}`, threadId: thread } : undefined
      const outcome = await runAgentWithContext(agent, runtime(request, metadata), caller ? { context: { invoker: caller } } : {}).then(
        value => ({ value }),
        (error: unknown) => ({ error }),
      )
      if (caller && caller.kind !== "anonymous") expect(outcome).toMatchObject({ value: { identity: `${caller.kind}:${caller.id}`, identitySource: "invoker" } })
      else if (thread) expect(outcome).toMatchObject({ value: { identity: `slack:thread:${thread}`, identitySource: "run" } })
      else if (address) expect(outcome).toMatchObject({ value: { identity: address, identitySource: "ip" } })
      else expect(outcome).toMatchObject({ value: { identity: "anonymous", identitySource: "anonymous" } })
    }), propertyRuns())
  })

  it("rejects trustedIpHeaders unless the identity reads them, and identity ip without them (#4245)", () => {
    const identity = fc.constantFrom<"auto" | "ip" | "invoker" | "run" | "custom" | undefined>("auto", "ip", "invoker", "run", "custom", undefined)
    const headers = fc.constantFrom<string[] | undefined>(undefined, [], [" "], ["cf-connecting-ip"], ["x-real-ip", " cf-connecting-ip "])
    fc.assert(fc.property(identity, headers, (kind, trustedIpHeaders) => {
      const limiter = createRateLimiter({ driver: memoryRateLimitDriver(), limit: 1, window: "1m" })
      const options = { identity: kind === "custom" ? () => "site" : kind, limiter, trustedIpHeaders }
      const trusted = Boolean(trustedIpHeaders?.some(header => header.trim()))
      const reads = kind === undefined || kind === "auto" || kind === "ip"
      const invalid = (kind === "ip" && !trusted) || (trusted && !reads)
      if (invalid) expect(() => rateLimit(options as never)).toThrow(expect.objectContaining({ code: "AGENT_R0161" }))
      else expect(() => rateLimit(options as never)).not.toThrow()
    }), propertyRuns())
  })
})

describe("workspaceJsonlMemoryStore() read error properties", () => {
  const code = fc.oneof(fc.constantFrom("ENOENT", "WORKSPACE_NOT_FOUND", "EACCES", "EIO", "EISDIR", "ENOTDIR", "WORKSPACE_READ_FAILED", ""), fc.string({ maxLength: 12 }))

  it("reads a missing file as empty memory and throws every other read error (#4250)", async () => {
    await fc.assert(fc.asyncProperty(code, fc.constantFrom("object", "no-code"), async (errorCode, shape) => {
      const error = shape === "object" ? Object.assign(new Error(`read failed ${errorCode}`), { code: errorCode }) : new Error("read failed")
      const store = await workspaceJsonlMemoryStore().create({
        workspace: { fs: { appendFile: vi.fn(), mkdir: vi.fn(), readFile: async () => { throw error }, writeFile: vi.fn() } },
      } as never)
      const search = store.search({ query: "anything", scope: { agent: "support" }, store: "agent" })
      if (shape === "object" && (errorCode === "ENOENT" || errorCode === "WORKSPACE_NOT_FOUND")) await expect(search).resolves.toEqual({ items: [] })
      else await expect(search).rejects.toBe(error)
    }), propertyRuns())
  })

  it("rejects a retention option on any store, whatever its value (#4250)", () => {
    const value = fc.oneof(fc.constant(undefined), fc.constant(null), fc.boolean(), fc.record({ export: fc.boolean(), hardDelete: fc.boolean() }))
    fc.assert(fc.property(fc.array(fc.boolean(), { minLength: 1, maxLength: 3 }), value, (withRetention, retention) => {
      const adapter = { create: vi.fn(), kind: "test" }
      const stores = Object.fromEntries(withRetention.map((has, index) => [`store${index}`, { adapter, scope: { agent: "support" }, ...(has ? { retention } : {}) }]))
      const call = () => memory({ stores } as never)
      if (withRetention.some(Boolean)) expect(call).toThrow(expect.objectContaining({ code: "AGENT_R0120" }))
      else expect(call).not.toThrow()
    }), propertyRuns())
  })
})

describe("Agent inspection properties", () => {
  it("lists every Capability id, with metadata only where the Capability sets it (#5643)", () => {
    const entry = fc.record({
      id: fc.stringMatching(/^[a-z][a-z0-9-]{0,7}$/),
      metadata: fc.option(fc.dictionary(fc.stringMatching(/^[a-z]{1,4}$/), fc.oneof(fc.string({ maxLength: 4 }), fc.boolean(), fc.nat()), { maxKeys: 3 }), { nil: undefined }),
    })
    fc.assert(fc.property(fc.uniqueArray(entry, { selector: item => item.id, maxLength: 5 }), (entries) => {
      const agent = defineAgent({
        capabilities: entries.map(item => defineCapability({ id: item.id, ...(item.metadata ? { metadata: item.metadata } : {}) })),
        driver: { run: () => "ok" },
      })
      const listed = createAgentInspectionMetadata(agent).capabilities ?? []
      expect(listed.map(item => item.id)).toEqual(entries.map(item => item.id).sort())
      for (const item of listed) {
        const source = entries.find(candidate => candidate.id === item.id)!
        if (source.metadata && Object.keys(source.metadata).length) expect(item.metadata).toEqual(source.metadata)
        else expect(item).toEqual({ id: item.id })
      }
    }), propertyRuns())
  })
})

describe("run Driver prompt properties", () => {
  it("gives a run Driver the caller prompt, else the matched or latest user message (#5608)", async () => {
    const text = fc.stringMatching(/^[a-zA-Z]{1,6}$/)
    const turn = fc.record({ role: fc.constantFrom("user", "assistant"), text })
    await fc.assert(fc.asyncProperty(fc.array(turn, { maxLength: 6 }), fc.option(text, { nil: undefined }), fc.option(fc.nat({ max: 5 }), { nil: undefined }), async (turns, prompt, pick) => {
      const messages = turns.map((item, index) => createMessage({ id: `m${index}`, role: item.role, text: item.text }))
      const matched = pick === undefined ? undefined : messages[pick]
      const agent = defineAgent({ runtime: false, driver: { run: ({ prompt: given }) => ({ text: given ?? "none" }) } })
      const { runAgent } = await import("../src/index.ts")
      const [error, result] = await runAgent(agent, { messages, ...(prompt === undefined ? {} : { prompt }) }, matched ? { runtimeContext: { run: { messageId: matched.id!, runId: "run-1" } } } : {})
      expect(error).toBeUndefined()
      const users = turns.flatMap((item, index) => item.role === "user" ? [{ index, text: item.text }] : [])
      const target = matched?.role === "user" ? users.find(item => item.index === pick) : users.at(-1)
      expect(result?.text).toBe(prompt ?? target?.text ?? "none")
    }), propertyRuns())
  })
})

describe("kv() prefix properties", () => {
  const require = createRequire(new URL("../../kv/package.json", import.meta.url))
  const { createStorage } = require("unstorage") as { createStorage: () => { clear: () => Promise<void>, getKeys: () => Promise<string[]>, setItem: (key: string, value: string) => Promise<void> } }
  const segment = fc.constantFrom("support", "support-private", "secret", "..", ".", "", "a", "support%3A")
  const separator = fc.constantFrom(":", "/", "\\", "::", ":/")
  const key = fc.tuple(fc.array(segment, { maxLength: 4 }), separator, fc.constantFrom("", "?q", "?x=1:2", ":")).map(([parts, sep, tail]) => `${parts.join(sep)}${tail}`)

  it("never reaches the store with a key that unstorage places outside the prefix (#4269)", async () => {
    await fc.assert(fc.asyncProperty(key, fc.constantFrom("read", "put", "delete"), async (candidate, operation) => {
      const storage = createStorage()
      const seen: string[] = []
      const store = {
        delete: vi.fn(async (name: string) => { seen.push(name) }),
        get: vi.fn(async (name: string) => { seen.push(name) }),
        set: vi.fn(async (name: string) => { seen.push(name) }),
      }
      const { kv } = await import("../src/capabilities.ts")
      const runtimeValue = { ...runtime(), capabilities: { kv: store } }
      const resolved = await resolveAgentCapabilities({ capabilities: [kv({ mode: "write", prefix: "support:" })] as never }, runtimeValue, { context: {} }, undefined as unknown as ReadonlyWorkspaceFacade)
      const tools = resolved.tools!
      await Promise.resolve().then(() => operation === "read"
        ? tools.kv_read!.execute?.({ key: candidate })
        : tools.kv_edit!.execute?.({ key: candidate, operation, value: 1 })).catch(() => undefined)
      for (const name of seen) {
        await storage.setItem(name, "x")
        const stored = await storage.getKeys()
        expect(stored.every(item => item.startsWith("support:") && !item.split(":").includes(".."))).toBe(true)
        await storage.clear()
      }
    }), propertyRuns())
  })
})

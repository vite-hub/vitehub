import { describe, expect, it, vi } from "vitest"

import { createTraceEventLog } from "../src/index.ts"
import { normalizeTraceEvent, traceEventsToOpenTelemetryLogRecords, traceEventsToOpenTelemetrySpans } from "../src/internal/trace.ts"

describe("trace attribute projection", () => {
  it.each(["error.message", "tool.error"])("bounds %s without splitting a stack frame across the limit", (key) => {
    const prefix = "x".repeat(499)
    for (const [tail, expected] of [
      ["\r\n\tat file.js:1", prefix],
      ["\n" + " ".repeat(600) + "at\tfile.js:1", prefix],
      ["\n  attempt failed", prefix + "\n"],
      ["🐈", prefix + "\ud83d"],
    ] as const) {
      const event = { attributes: { [key]: prefix + tail }, name: "agent.stream.error", type: "error" as const }
      expect(normalizeTraceEvent(event).attributes?.[key]).toBe(expected)
      expect(normalizeTraceEvent(event, 1, "content").attributes?.[key]).toBe(prefix + tail)
    }
  })

  it.each([512, 513, 1024])("keeps all %i event attributes in order without marking the run as truncated", (count) => {
    const events = Array.from({ length: count }, (_, index) => ({
      attributes: { index },
      name: "agent.message",
      sequence: index + 1,
      timestamp: new Date(index).toISOString(),
      type: "run" as const,
    }))

    const [span] = traceEventsToOpenTelemetrySpans(events)
    expect(span?.attributes?.["vitehub.trace.truncated"]).toBeUndefined()
    expect(span?.events?.map(event => event.attributes?.index)).toEqual(events.map(event => event.attributes.index))
  })

  it.each(["metadata", "content"] as const)("does not execute nested accessors when exporting a %s log as metadata", async (content) => {
    const getter = vi.fn(() => { throw new Error("must not be read") })
    const details = Object.defineProperties({ safe: true }, {
      prompt: { enumerable: true, get: getter },
      unsafe: { enumerable: true, get: getter },
    })
    const list = [details, "replaced by accessor"]
    Object.defineProperty(list, 1, { enumerable: true, get: getter })
    const log = createTraceEventLog({ content })
    await log.append({ attributes: { details, list }, name: "agent.invocation", type: "run" })

    const expectedDetails = { safe: true, "content.omitted": ["prompt"] }
    const expectedList = [expectedDetails]
    expectedList.length = 2
    const expected = { details: expectedDetails, list: expectedList }
    const entries = log.entries()
    if (content === "metadata") expect(entries[0]?.attributes).toEqual(expected)
    else {
      expect(entries[0]?.attributes?.details).toBe(details)
      expect(traceEventsToOpenTelemetryLogRecords(entries, { content })[0]?.attributes?.details).toBe(details)
      expect(traceEventsToOpenTelemetrySpans(entries, { content })[0]?.attributes?.list).toBe(list)
    }
    expect(traceEventsToOpenTelemetryLogRecords(entries, { content: "metadata" })[0]?.attributes).toMatchObject(expected)
    expect(traceEventsToOpenTelemetrySpans(entries, { content: "metadata" })[0]?.attributes).toEqual({ ...expected, "vitehub.run.id": "default", "vitehub.trace.id": "default" })
    expect(getter).not.toHaveBeenCalled()
  })

  it("preserves sparse arrays, circular markers, and unsupported values in metadata", async () => {
    const callback = () => "ok"
    const shared = { callback, prompt: "private", safe: true }
    const cycle: Record<string, unknown> = { shared }
    cycle.self = cycle
    const list = [shared]
    list.length = 3
    list[2] = shared
    const log = createTraceEventLog()
    await log.append({ attributes: { cycle, list }, name: "custom.event", type: "lifecycle" })

    const safe = { callback, safe: true, "content.omitted": ["prompt"] }
    const expectedList = [safe]
    expectedList.length = 3
    expectedList[2] = safe
    expect(log.entries()[0]?.attributes).toEqual({ cycle: { shared: safe, self: "[Circular]" }, list: expectedList })
  })

  it("inspects omission markers without invoking their accessors", async () => {
    const getter = vi.fn(() => "private")
    const omitted = ["request", "replaced by accessor", "vitehub.payload.value"]
    Object.defineProperty(omitted, 1, { enumerable: true, get: getter })
    const log = createTraceEventLog({ content: "content" })
    await log.append({ attributes: { "content.omitted": omitted }, name: "custom.event", type: "lifecycle" })

    expect(log.entries()[0]?.attributes).toEqual({ "content.omitted": ["request"] })
    expect(getter).not.toHaveBeenCalled()
  })

  it("normalizes nested plain objects and Dates without native brand-check throws and exports stateless normalizeTraceEvent", async () => {
    const mapEntries = vi.spyOn(Map.prototype, "entries")
    const setValues = vi.spyOn(Set.prototype, "values")
    const wasmModule = (globalThis as typeof globalThis & { WebAssembly: { Module: { exports: (module: object) => unknown } } }).WebAssembly.Module
    const wasmExports = vi.spyOn(wasmModule, "exports")
    try {
      const payload = { nested: { items: [{ ok: true, time: new Date(0) }], meta: Object.assign(Object.create(null), { id: "1" }) } }
      const entry = normalizeTraceEvent({
        activity: { owner: "agent", phase: "execution" },
        attributes: { "content.omitted": ["request", "vitehub.payload.value"], prompt: "secret", safe: true },
        name: "agent.tool.finish",
        payload: { value: payload, visibility: "public" },
        timestamp: "2026-12-26T00:00:00.000Z",
        trace: { id: "trace-1" },
        type: "run",
      }, 7, "metadata")

      expect(entry.sequence).toBe(7)
      expect(entry.payload).toEqual({ value: { nested: { items: [{ ok: true, time: new Date(0) }], meta: { id: "1" } } }, visibility: "public" })
      expect(entry.attributes?.["content.omitted"]).toEqual(["request", "prompt"])
      expect(entry.attributes?.safe).toBe(true)
      expect(mapEntries).not.toHaveBeenCalled()
      expect(setValues).not.toHaveBeenCalled()
      expect(wasmExports).not.toHaveBeenCalled()
    }
    finally {
      mapEntries.mockRestore()
      setValues.mockRestore()
      wasmExports.mockRestore()
    }
  })

  it("preserves Map, Set, clean RegExp, huge plain payloads, and circular refs while rejecting unsafe ones", () => {
    const huge: Record<string, unknown> = {}
    for (let index = 0; index < 1000; index += 1) huge[`k${index}`] = { nested: { index } }
    const circular: Record<string, unknown> = { ok: true }
    circular.self = circular
    const dirtyRegExp = /trace/g
    dirtyRegExp.lastIndex = 2

    expect(normalizeTraceEvent({ name: "huge", payload: { value: huge, visibility: "public" }, type: "run" }).payload?.visibility).toBe("public")
    expect(normalizeTraceEvent({ name: "circular", payload: { value: circular, visibility: "public" }, type: "run" }).payload?.visibility).toBe("public")
    expect(normalizeTraceEvent({ name: "map", payload: { value: new Map([["a", 1]]), visibility: "public" }, type: "run" }).payload?.visibility).toBe("public")
    expect(normalizeTraceEvent({ name: "set", payload: { value: new Set([1, 2]), visibility: "public" }, type: "run" }).payload?.visibility).toBe("public")
    expect(normalizeTraceEvent({ name: "regexp-ok", payload: { value: /trace/g, visibility: "public" }, type: "run" }).payload?.visibility).toBe("public")
    expect(normalizeTraceEvent({ name: "regexp-dirty", payload: { value: dirtyRegExp, visibility: "public" }, type: "run" }).payload).toEqual({ visibility: "private" })
    expect(normalizeTraceEvent({ name: "proxy", payload: { value: new Proxy({}, {}), visibility: "public" }, type: "run" }).payload).toEqual({ visibility: "private" })
    expect(normalizeTraceEvent({ name: "sab", payload: { value: { bytes: new SharedArrayBuffer(4) }, visibility: "public" }, type: "run" }).payload).toEqual({ visibility: "private" })
  })

  it.each(["metadata", "content"] as const)("preserves own __proto__ keys without mutating prototypes in %s mode", (content) => {
    const attributes = JSON.parse('{"__proto__":{"id":1},"nested":{"__proto__":{"id":2},"ok":true}}') as Record<string, unknown>
    const entry = normalizeTraceEvent({ attributes, name: "json.event", type: "run" }, 1, content)
    const result = entry.attributes!
    expect(Object.getPrototypeOf(result)).toBe(Object.prototype)
    expect(Object.hasOwn(result, "__proto__")).toBe(true)
    expect(Object.getOwnPropertyDescriptor(result, "__proto__")?.value).toEqual({ id: 1 })
    const nested = result.nested as Record<string, unknown>
    expect(Object.getPrototypeOf(nested)).toBe(Object.prototype)
    expect(Object.hasOwn(nested, "__proto__")).toBe(true)
    expect(Object.getOwnPropertyDescriptor(nested, "__proto__")?.value).toEqual({ id: 2 })
    expect("id" in nested).toBe(false)
  })
})

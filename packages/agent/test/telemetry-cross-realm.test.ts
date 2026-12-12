import { runInNewContext, runInThisContext } from "node:vm"
import { expect, it, vi } from "vitest"

import { otlpHttpJson } from "../src/telemetry.ts"

async function exportAttributes(attributes: Record<string, unknown>) {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(null, { status: 200 }))
  vi.stubGlobal("fetch", fetch)
  await otlpHttpJson({ endpoint: "https://telemetry.example/otlp" })({
    agent: {},
    records: [{
      attributes,
      eventName: "agent.test",
      spanId: "0123456789abcdef",
      time: "2026-01-01T00:00:00.001Z",
      traceId: "0123456789abcdef0123456789abcdef",
    }],
    runtime: { capabilities: {}, memo: vi.fn(), runtime: "unknown", runtimeConfig: {}, waitUntil: vi.fn() },
    signal: "logs",
  })
  const body = JSON.parse(String(fetch.mock.calls[0]![1]?.body))
  return body.resourceLogs[0].scopeLogs[0].logRecords[0].attributes
}

it("preserves cross-realm Date values in OTLP attributes", async () => {
  const foreignDate = runInNewContext("new Date('2026-01-01T00:00:00.000Z')") as Date

  const attributes = await exportAttributes({ "vitehub.payload.value": foreignDate })

  expect(attributes[0].value).toEqual({ kvlistValue: { values: [
    { key: "type", value: { stringValue: "Date" } },
    { key: "value", value: { stringValue: "2026-01-01T00:00:00.000Z" } },
  ] } })
})

it("encodes cross-realm binary, Map, Set, and RegExp values like local ones", async () => {
  const source = `(() => {
    const buffer = new Uint8Array([1, 5, 12, 255]).buffer
    const map = new Map([["a", 3]])
    map.set("self", map)
    const regexp = /abc/gi
    regexp.lastIndex = 2
    return { buffer, map, regexp, set: new Set(["b", 4]), view: new Uint8Array(buffer, 1, 2) }
  })()`
  const local = await exportAttributes(runInThisContext(source))

  const foreign = await exportAttributes(runInNewContext(source))

  expect(foreign).toEqual(local)
  expect(JSON.stringify(foreign)).not.toContain("[object ")
  expect(JSON.stringify(foreign)).toContain("\"stringValue\":\"[Circular]\"")
  expect(foreign.find((attribute: { key: string }) => attribute.key === "view").value.kvlistValue.values[1])
    .toEqual({ key: "bytes", value: { bytesValue: "BQw=" } })
})

it("counts cross-realm ArrayBuffer bytes against the binary budget", async () => {
  const buffer = runInNewContext("new ArrayBuffer(3 * 1024 * 1024)")

  await expect(exportAttributes({ buffer })).rejects.toThrow("bounded binary budget")
})

it.each([
  ["a Proxy around a Date", new Proxy(new Date("2026-01-01T00:00:00.000Z"), {})],
  ["an object inheriting from Date.prototype", Object.create(Date.prototype)],
])("preserves Date errors for %s", async (_description, dateShapedValue) => {
  await expect(exportAttributes({ "vitehub.payload.value": dateShapedValue })).rejects.toThrow(TypeError)
})

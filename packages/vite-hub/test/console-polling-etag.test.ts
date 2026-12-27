import { brotliDecompressSync, gunzipSync } from "node:zlib"
import { H3 } from "h3"
import { nextTick } from "vue"
import * as v from "valibot"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { defineOperation } from "@vite-hub/internal/operations"
import { installStandardContext } from "@vite-hub/runtime/internal/h3"

import { consoleStateKey } from "../src/console/internal.ts"
import { clearConsoleRpcCache, ConsoleRequestError, requestConsole, requestConsoleOperation } from "../src/console/runtime/client/request.ts"
import { consoleProject, setConsoleProject } from "../src/console/runtime/client/project.ts"
import { consoleActiveInvocationPollMs, consoleIdleInvocationPollMs, hasActiveConsoleInvocations, resolveConsoleInvocationListPollInterval } from "../src/console/runtime/components/console-polling.ts"
import { consoleRpcHeader } from "../src/console/runtime/rpc.ts"
import { installConsoleAccess } from "../src/console/runtime/server/access.ts"
import { installConsoleOperations } from "../src/console/runtime/server/operation-contributions.ts"
import consoleRpcRoute from "../src/console/runtime/server/rpc.ts"
import { installConsoleSections } from "../src/console/runtime/server/sections.ts"
import { installLogSource } from "../src/logs/host.ts"
import { createLogBuffer } from "../src/logs/memory.ts"
import { installViteHubConsoleOperations } from "./support/console-operations.ts"
import { mountHeadless } from "./support/console-harness.ts"
import { handleConsoleRpcRequest } from "./support/console-rpc.ts"
import { operationRpcResponseResult } from "./support/operation-rpc.ts"

import type { LogEntry } from "../src/logs/source.ts"

const callURL = "http://vitehub.local/_vitehub/rpc"
const pageProject = consoleProject()

function rpcCall(operation: string, body: string, headers: Record<string, string> = {}): Promise<Response> {
  return handleConsoleRpcRequest(new Request(`${callURL}/${operation}`, {
    body,
    headers: { "content-type": "application/json", [consoleRpcHeader]: "1", ...headers },
    method: "POST",
  }))
}

function logEntry(id: string, extra?: Record<string, unknown>): LogEntry {
  return {
    data: { request: id, ...extra },
    id,
    level: "info",
    message: `Event ${id}`,
    service: "api",
    timestamp: "2026-11-15T12:00:00.000Z",
  }
}

beforeEach(async () => {
  clearConsoleRpcCache()
  installConsoleAccess({ mode: "open" })
  await installViteHubConsoleOperations()
})

afterEach(() => {
  clearConsoleRpcCache()
  setConsoleProject(pageProject)
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  Reflect.deleteProperty(globalThis, consoleStateKey)
})

describe("Console RPC ETag and compression", () => {
  it("returns weak ETag and 304 Not Modified on unchanged read-only operations across request bodies", async () => {
    installConsoleSections("/etag-test", ["agents", "logs"])
    const first = await rpcCall("sections.list", JSON.stringify({}))
    expect(first.status).toBe(200)
    const etag = first.headers.get("etag")
    expect(etag).toMatch(/^W\/"[0-9a-f]+"$/)

    const secondBody = " {} "
    const second = await rpcCall("sections.list", secondBody, { "if-none-match": etag! })
    expect(second.status).toBe(304)
    expect(second.headers.get("etag")).toBe(etag)
    expect(new Uint8Array(await second.arrayBuffer()).byteLength).toBe(0)

    installConsoleSections("/etag-test", ["agents", "logs", "kv"])
    const third = await rpcCall("sections.list", secondBody, { "if-none-match": etag! })
    expect(third.status).toBe(200)
    expect(third.headers.get("etag")).not.toBe(etag)
    await expect(operationRpcResponseResult(third)).resolves.toMatchObject({
      ok: true,
      value: { sections: ["agents", "logs", "kv"] },
    })
  })

  it("serializes read output once across ETag hashing and response body encoding", async () => {
    const marker = { sentinel: "single-pass-output" }
    const readOp = defineOperation({
      description: "Read a marker payload.",
      input: v.object({}),
      kind: "read",
      mcp: { catalog: true },
      name: "fixture.single-pass",
      run: () => marker,
      section: false,
    })
    installConsoleOperations([{ operations: [readOp], plugin: "fixture" }])
    const stringifySpy = vi.spyOn(JSON, "stringify")
    try {
      const response = await rpcCall("fixture.single-pass", "{}")
      expect(response.status).toBe(200)
      const outputCalls = stringifySpy.mock.calls.filter(([value]) => value === marker)
      expect(outputCalls).toHaveLength(1)
      await expect(operationRpcResponseResult(response)).resolves.toMatchObject({ ok: true, value: marker })
    }
    finally {
      stringifySpy.mockRestore()
      installConsoleOperations([])
    }
  })

  it("never emits ETag or returns 304 for write or destructive operations", async () => {
    let count = 0
    const writeOp = defineOperation({
      description: "Mutate a counter.",
      input: v.object({}),
      kind: "write",
      mcp: { catalog: true },
      name: "fixture.write",
      report: () => "Changed the counter.",
      run: () => ({ count: ++count }),
      section: false,
    })
    installConsoleOperations([{ operations: [writeOp], plugin: "fixture" }])
    try {
      const first = await rpcCall("fixture.write", JSON.stringify({}))
      expect(first.status).toBe(200)
      expect(first.headers.get("etag")).toBeNull()

      const second = await rpcCall("fixture.write", JSON.stringify({}), { "if-none-match": "*" })
      expect(second.status).toBe(200)
      expect(second.headers.get("etag")).toBeNull()
      await expect(operationRpcResponseResult(second)).resolves.toMatchObject({ ok: true, value: { count: 2 } })
    }
    finally {
      installConsoleOperations([])
    }
  })

  it("compresses JSON responses over 1 KiB with br or gzip and skips small payloads", async () => {
    installConsoleSections("/compress-test", ["logs"])
    const small = await rpcCall("sections.list", JSON.stringify({}), { "accept-encoding": "br, gzip" })
    expect(small.status).toBe(200)
    expect(small.headers.get("content-encoding")).toBeNull()

    const buffer = createLogBuffer({ maxEntries: 256 })
    for (let index = 0; index < 80; index++) {
      buffer.append(logEntry(`entry-${index}`, { detail: "repeated structured payload value for compression" }))
    }
    installLogSource("/compress-test", buffer.source)

    const raw = await rpcCall("logs.list", JSON.stringify({ limit: 80 }))
    const rawBytes = new Uint8Array(await raw.arrayBuffer())
    expect(raw.headers.get("content-encoding")).toBeNull()
    expect(rawBytes.byteLength).toBeGreaterThan(1_024)

    const brotli = await rpcCall("logs.list", JSON.stringify({ limit: 80 }), { "accept-encoding": "gzip, br" })
    expect(brotli.status).toBe(200)
    expect(brotli.headers.get("content-encoding")).toBe("br")
    expect(brotli.headers.get("vary")).toContain("Accept-Encoding")
    const brBytes = new Uint8Array(await brotli.arrayBuffer())
    expect(brBytes.byteLength).toBeLessThan(rawBytes.byteLength / 3)
    expect(JSON.parse(brotliDecompressSync(brBytes).toString("utf8"))).toMatchObject({
      ok: true,
      output: { page: { entries: expect.arrayContaining([expect.objectContaining({ id: "entry-79" })]) } },
    })

    const gzipped = await rpcCall("logs.list", JSON.stringify({ limit: 80 }), { "accept-encoding": "gzip" })
    expect(gzipped.status).toBe(200)
    expect(gzipped.headers.get("content-encoding")).toBe("gzip")
    const gzBytes = new Uint8Array(await gzipped.arrayBuffer())
    expect(gzBytes.byteLength).toBeLessThan(rawBytes.byteLength / 2)
    expect(JSON.parse(gunzipSync(gzBytes).toString("utf8"))).toMatchObject({ ok: true })
  })

  it("leaves compression to Cloudflare when H3 merges route headers", async () => {
    const buffer = createLogBuffer({ maxEntries: 256 })
    for (let index = 0; index < 40; index++) {
      buffer.append(logEntry(`cf-${index}`, { detail: "cloudflare worker payload text repeated" }))
    }
    installLogSource("/cf-compress-test", buffer.source)
    const app = new H3().use("/_vitehub/rpc/**", (event) => {
      Object.assign(event.context, { cloudflare: { env: {} } })
      installStandardContext(event)
      event.res.headers.set("x-route-rule", "applied")
    }).post("/_vitehub/rpc/**", consoleRpcRoute)
    const response = await app.fetch(new Request(`${callURL}/logs.list`, {
      body: JSON.stringify({ limit: 40 }),
      headers: { "accept-encoding": "br, gzip", "content-type": "application/json", [consoleRpcHeader]: "1" },
      method: "POST",
    }))
    expect(response.status).toBe(200)
    expect(response.headers.get("x-route-rule")).toBe("applied")
    expect(response.headers.get("content-encoding")).toBeNull()
    await expect(response.json()).resolves.toMatchObject({
      ok: true,
      output: { page: { entries: expect.arrayContaining([expect.objectContaining({ id: "cf-39" })]) } },
    })
  })

  it("skips async compression for aborted requests and incompressible payloads", async () => {
    const controller = new AbortController()
    const entries = Array.from({ length: 80 }, (_, index) => logEntry(`abort-${index}`, { detail: "compressible repeated payload for aborted check" }))
    const abortDuringRunOp = defineOperation({
      description: "Abort request during execution and return a compressible payload.",
      input: v.object({}),
      kind: "read",
      mcp: { catalog: true },
      name: "fixture.abort-before-compress",
      run: () => {
        controller.abort()
        return { entries }
      },
      section: false,
    })
    const incompressibleOp = defineOperation({
      description: "Return incompressible bytes encoded as base64.",
      input: v.object({}),
      kind: "read",
      mcp: { catalog: true },
      name: "fixture.incompressible",
      run: () => ({ data: Buffer.from(crypto.getRandomValues(new Uint8Array(2_048))).toString("base64") }),
      section: false,
    })
    installConsoleOperations([{ operations: [abortDuringRunOp, incompressibleOp], plugin: "fixture" }])
    try {
      const abortedResponse = await handleConsoleRpcRequest(new Request(`${callURL}/fixture.abort-before-compress`, {
        body: "{}",
        headers: { "accept-encoding": "br, gzip", "content-type": "application/json", [consoleRpcHeader]: "1" },
        method: "POST",
        signal: controller.signal,
      }))
      expect(abortedResponse.status).toBe(200)
      expect(abortedResponse.headers.get("content-encoding")).toBeNull()
      await expect(abortedResponse.json()).resolves.toMatchObject({ ok: true })

      const uncompressed = await rpcCall("fixture.incompressible", "{}", { "accept-encoding": "br" })
      expect(uncompressed.status).toBe(200)
      const encoding = uncompressed.headers.get("content-encoding")
      if (encoding === "br") {
        const bytes = new Uint8Array(await uncompressed.arrayBuffer())
        expect(JSON.parse(brotliDecompressSync(bytes).toString("utf8"))).toMatchObject({ ok: true })
      }
      else {
        expect(encoding).toBeNull()
        await expect(uncompressed.json()).resolves.toMatchObject({ ok: true })
      }
    }
    finally {
      installConsoleOperations([])
    }
  })

  it("handles concurrent brotli and gzip responses without corrupting response buffers", async () => {
    const buffer = createLogBuffer({ maxEntries: 128 })
    for (let index = 0; index < 80; index++) {
      buffer.append(logEntry(`conc-${index}`, { detail: `entry-${index}-payload-text-repeated-for-compression` }))
    }
    installLogSource("/concurrent-compress-test", buffer.source)

    const requests = Array.from({ length: 8 }, (_, index) =>
      rpcCall("logs.list", JSON.stringify({ limit: 80 }), { "accept-encoding": index % 2 === 0 ? "br" : "gzip" }),
    )
    const responses = await Promise.all(requests)
    for (const [index, response] of responses.entries()) {
      expect(response.status).toBe(200)
      const expectedEncoding = index % 2 === 0 ? "br" : "gzip"
      expect(response.headers.get("content-encoding")).toBe(expectedEncoding)
      const raw = new Uint8Array(await response.arrayBuffer())
      const decoded = expectedEncoding === "br" ? brotliDecompressSync(raw) : gunzipSync(raw)
      expect(JSON.parse(decoded.toString("utf8"))).toMatchObject({
        ok: true,
        output: { page: { entries: expect.arrayContaining([expect.objectContaining({ id: "conc-79" })]) } },
      })
    }
  })
})

describe("Console client ETag cache", () => {
  it("sends If-None-Match, reuses cloned cached data on 304, and invalidates on force or mutation", async () => {
    installConsoleSections("/client-etag-test", ["logs", "kv"])
    const seenHeaders: Array<string | null> = []
    const seenStatuses: number[] = []
    vi.stubGlobal("fetch", vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const request = new Request(new URL(String(url), callURL), init)
      seenHeaders.push(request.headers.get("if-none-match"))
      const response = await handleConsoleRpcRequest(request)
      seenStatuses.push(response.status)
      return response
    }))

    const first = await requestConsole("/_vitehub/api/sections") as { sections: string[] }
    expect(first.sections).toEqual(["logs", "kv"])
    first.sections.push("mutated-by-caller")

    const second = await requestConsole("/_vitehub/api/sections") as { sections: string[] }
    expect(second.sections).toEqual(["logs", "kv"])
    expect(seenHeaders[0]).toBeNull()
    expect(seenHeaders[1]).toMatch(/^W\/"[0-9a-f]+"$/)
    expect(seenStatuses).toEqual([200, 304])

    await requestConsole("/_vitehub/api/sections", { force: true })
    expect(seenHeaders[2]).toBeNull()
    expect(seenStatuses[2]).toBe(200)

    await requestConsoleOperation("kv.set", { key: "k", store: "default", value: "v" }).catch(() => undefined)
    await requestConsole("/_vitehub/api/sections")
    expect(seenHeaders.at(-1)).toBeNull()
    expect(seenStatuses.at(-1)).toBe(200)
  })

  it("preserves an own __proto__ property on a 304 cache hit", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({
        changed: "no", durationMs: 0, ok: true, operation: "sections.list",
        output: { sections: [], ["__proto__"]: { x: 1 } },
      }, { headers: { etag: '"own-key"' } }))
      .mockResolvedValueOnce(new Response(null, { status: 304 }))
    vi.stubGlobal("fetch", fetch)
    await requestConsole("/_vitehub/api/sections", { force: true })
    const cached = await requestConsole("/_vitehub/api/sections")
    expect(cached).toStrictEqual({ sections: [], ["__proto__"]: { x: 1 } })
  })

  it("skips response.clone() on 200 OK and isolates nested mutations across 304 cache hits", async () => {
    installConsoleSections("/client-clone-test", ["logs", "kv"])
    async function readSections() {
      const result = await requestConsole("/_vitehub/api/sections")
      if (!result || typeof result !== "object" || !("sections" in result) || !Array.isArray(result.sections)) throw new Error("Missing sections")
      return { sections: result.sections }
    }
    let cloneCalls = 0
    vi.stubGlobal("fetch", vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const request = new Request(new URL(String(url), callURL), init)
      const response = await handleConsoleRpcRequest(request)
      const originalClone = response.clone.bind(response)
      vi.spyOn(response, "clone").mockImplementation(() => {
        cloneCalls++
        return originalClone()
      })
      return response
    }))

    const first = await readSections()
    expect(cloneCalls).toBe(0)
    first.sections.push("mutated-first")

    const second = await readSections()
    expect(second.sections).toEqual(["logs", "kv"])
    second.sections.push("mutated-second")
    expect(cloneCalls).toBe(0)

    const third = await readSections()
    expect(third.sections).toEqual(["logs", "kv"])
    expect(cloneCalls).toBe(0)
  })
})

describe("Incremental log cursor and Console polling", () => {
  it("returns only newer entries with after cursor and rejects evicted cursors", async () => {
    const buffer = createLogBuffer({ maxEntries: 3 })
    buffer.append(logEntry("e1"))
    buffer.append(logEntry("e2"))
    installLogSource("/after-cursor-test", buffer.source)

    const initial = await rpcCall("logs.list", JSON.stringify({ limit: 10 }))
    await expect(operationRpcResponseResult(initial)).resolves.toMatchObject({
      ok: true,
      value: { page: { entries: [expect.objectContaining({ id: "e2" }), expect.objectContaining({ id: "e1" })] } },
    })

    const idle = await rpcCall("logs.list", JSON.stringify({ after: "e2", limit: 10 }))
    await expect(operationRpcResponseResult(idle)).resolves.toMatchObject({
      ok: true,
      value: { page: { entries: [] } },
    })

    buffer.append(logEntry("e3"))
    const delta = await rpcCall("logs.list", JSON.stringify({ after: "e2", limit: 10 }))
    await expect(operationRpcResponseResult(delta)).resolves.toMatchObject({
      ok: true,
      value: { page: { entries: [expect.objectContaining({ id: "e3" })] } },
    })

    buffer.append(logEntry("e4"))
    buffer.append(logEntry("e5"))
    const expired = await rpcCall("logs.list", JSON.stringify({ after: "e2", limit: 10 }))
    expect(expired.status).toBe(409)
  })

  it("resolves Agent Invocations list polling intervals by visibility, activity, and error retryability", () => {
    expect(hasActiveConsoleInvocations([{ status: "completed" }], [])).toBe(false)
    expect(hasActiveConsoleInvocations([{ status: "running" }], [])).toBe(true)
    expect(hasActiveConsoleInvocations([{ status: "completed" }], ["pending"])).toBe(true)
    expect(hasActiveConsoleInvocations([{ status: "completed" }], [], "running")).toBe(true)

    expect(resolveConsoleInvocationListPollInterval({ enabled: false, error: null, hasActiveInvocations: true, retryableError: false })).toBe(false)
    expect(resolveConsoleInvocationListPollInterval({ enabled: true, error: null, hasActiveInvocations: true, retryableError: false })).toBe(consoleActiveInvocationPollMs)
    expect(resolveConsoleInvocationListPollInterval({ enabled: true, error: null, hasActiveInvocations: false, retryableError: false })).toBe(consoleIdleInvocationPollMs)
    expect(resolveConsoleInvocationListPollInterval({ enabled: true, error: new ConsoleRequestError(502), hasActiveInvocations: false, retryableError: true })).toBe(consoleActiveInvocationPollMs)
    expect(resolveConsoleInvocationListPollInterval({ enabled: true, error: new ConsoleRequestError(401), hasActiveInvocations: false, retryableError: false })).toBe(false)
  })

  it.each(["memory", "legacy"] as const)("pauses Logs follow while hidden and resumes with a %s source", async (kind) => {
    const { default: Logs } = await import("../src/console/runtime/components/console-logs.vue")
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] })
    let hidden = false
    const visibilityListeners = new Set<() => void>()
    const fakeDocument = {
      addEventListener(type: string, listener: () => void) {
        if (type === "visibilitychange") visibilityListeners.add(listener)
      },
      get hidden() {
        return hidden
      },
      removeEventListener(type: string, listener: () => void) {
        if (type === "visibilitychange") visibilityListeners.delete(listener)
      },
      get visibilityState() {
        return hidden ? "hidden" : "visible"
      },
    }
    vi.stubGlobal("document", fakeDocument)

    const buffer = createLogBuffer()
    buffer.append(logEntry("e1"))
    buffer.append(logEntry("e2"))
    const legacy = kind === "legacy"
    installLogSource("/logs-follow-visibility", legacy ? {
      info: { id: "legacy", label: "Legacy", filters: ["level", "service", "text"], retention: { kind: "external", description: "Test backend" } },
      query(input, options) {
        expect(Object.hasOwn(input, "after")).toBe(false)
        return buffer.source.query(input, options)
      },
    } : buffer.source)

    const requests: Array<{ input: Record<string, unknown>, status: number, wireBytes: number }> = []
    vi.stubGlobal("fetch", vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const input = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>
      const request = new Request(new URL(String(url), callURL), init)
      const response = await handleConsoleRpcRequest(request)
      const clone = response.clone()
      const wireBytes = new Uint8Array(await clone.arrayBuffer()).byteLength
      requests.push({ input, status: response.status, wireBytes })
      return response
    }))

    const { state } = mountHeadless<{ entries: LogEntry[], following: boolean, load: (older: boolean) => Promise<void> }>(Logs, { logsBase: "/_vitehub/api/logs", sectionsBase: "/_vitehub/api/sections" })
    await vi.waitFor(() => expect(state.entries.map(entry => entry.id)).toEqual(["e2", "e1"]))

    state.following = true
    await nextTick()
    await vi.advanceTimersByTimeAsync(2_000)
    await vi.waitFor(() => expect(requests).toHaveLength(2))
    expect(requests.at(-1)?.input).toEqual(legacy ? { limit: 200 } : { after: "e2", limit: 200 })
    expect(requests.at(-1)?.status).toBe(legacy ? 304 : 200)

    await vi.advanceTimersByTimeAsync(2_000)
    await vi.waitFor(() => expect(requests).toHaveLength(3))
    expect(requests.at(-1)).toMatchObject({ status: 304, wireBytes: 0 })

    const countBeforeHide = requests.length
    hidden = true
    for (const listener of visibilityListeners) listener()
    await vi.advanceTimersByTimeAsync(20_000)
    expect(requests.length).toBe(countBeforeHide)

    buffer.append(logEntry("e3"))
    hidden = false
    for (const listener of visibilityListeners) listener()
    await vi.waitFor(() => expect(state.entries.map(entry => entry.id)).toEqual(["e3", "e2", "e1"]))

    if (!legacy) {
      for (let index = 1; index <= 201; index++) buffer.append(logEntry(`burst-${index}`))
      await vi.advanceTimersByTimeAsync(2_000)
      await vi.waitFor(() => expect(state.entries.map(entry => entry.id)).toEqual(
        Array.from({ length: 200 }, (_, index) => `burst-${201 - index}`),
      ))
      expect(requests.slice(-2).map(request => request.input)).toEqual([{ after: "e3", limit: 200 }, { limit: 200 }])
      state.following = false
      await state.load(true)
      expect(state.entries.slice(200).map(entry => entry.id)).toEqual(["burst-1", "e3", "e2", "e1"])
    }
  }, 15_000)

  it("cuts simulated 60s idle Logs follow wire bytes by over 95%", async () => {
    const buffer = createLogBuffer({ maxEntries: 256 })
    for (let index = 0; index < 200; index++) {
      buffer.append(logEntry(`log-${index}`, { detail: "structured application log entry payload", route: `/api/items/${index}` }))
    }
    installLogSource("/wire-benchmark", buffer.source)

    let beforeBytes = 0
    for (let poll = 0; poll < 30; poll++) {
      const response = await rpcCall("logs.list", JSON.stringify({ limit: 200 }))
      beforeBytes += new Uint8Array(await response.arrayBuffer()).byteLength
    }

    let afterBytes = 0
    vi.stubGlobal("fetch", vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const request = new Request(new URL(String(url), callURL), {
        ...init,
        headers: { ...Object.fromEntries(new Headers(init?.headers)), "accept-encoding": "br, gzip" },
      })
      const response = await handleConsoleRpcRequest(request)
      const raw = new Uint8Array(await response.arrayBuffer())
      afterBytes += raw.byteLength
      if (response.status === 304) return new Response(null, { headers: response.headers, status: 304 })
      const encoding = response.headers.get("content-encoding")
      const decoded = encoding === "br" ? brotliDecompressSync(raw) : encoding === "gzip" ? gunzipSync(raw) : raw
      const headers = new Headers(response.headers)
      headers.delete("content-encoding")
      return new Response(new Uint8Array(decoded), { headers, status: response.status })
    }))

    const initial = await requestConsole("/_vitehub/api/logs", { query: { limit: 200 } }) as { page: { entries: LogEntry[] } }
    const newestId = initial.page.entries[0]!.id
    for (let poll = 1; poll < 30; poll++) {
      await requestConsole("/_vitehub/api/logs", { query: { after: newestId, limit: 200 } })
    }

    expect(beforeBytes).toBeGreaterThan(500_000)
    expect(afterBytes).toBeLessThan(beforeBytes * 0.05)
  })
})

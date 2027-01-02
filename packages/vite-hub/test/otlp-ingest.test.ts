import { readFileSync } from "node:fs"
import { join } from "node:path"
import { gzipSync } from "node:zlib"

import { createMemoryAgentInvocationStore, defineAgentInvocations } from "@vite-hub/agent/server"
import { afterEach, describe, expect, it, vi } from "vitest"

import { installConsoleDevelopment } from "../src/console/runtime/server/development.ts"
import { installConsoleInvocations } from "../src/console/runtime/server/invocations.ts"
import { createOtlpIngestHandler } from "../src/console/runtime/server/otlp-ingest.ts"
import { tempDir } from "./support/slice-b/temp-dir.ts"
import { otlpIngestVitePlugin } from "../src/otlp-ingest-vite.ts"

import type { UserConfig } from "vite"
import type { OtlpIngestHandlerOptions } from "../src/console/runtime/server/otlp-ingest.ts"

const capture = readFileSync(new URL("./fixtures/otlp/claude-code.jsonl", import.meta.url), "utf8").split("\n").filter(Boolean)
const token = "t".repeat(32)
const traceIds = capture.flatMap(line => (JSON.parse(line) as { resourceSpans: Array<{ scopeSpans: Array<{ spans: Array<{ traceId: string }> }> }> }).resourceSpans
  .flatMap(resource => resource.scopeSpans.flatMap(scope => scope.spans.map(span => span.traceId))))

function setup(options: OtlpIngestHandlerOptions = {}, development = false) {
  const invocations = defineAgentInvocations({ store: createMemoryAgentInvocationStore() })
  installConsoleInvocations(process.cwd(), invocations)
  installConsoleDevelopment(process.cwd(), development)
  const handler = createOtlpIngestHandler(options)
  const post = (body: NonNullable<RequestInit["body"]>, headers: Record<string, string> = {}, input: { host?: string, remoteAddress?: string, signal?: string } = {}) => {
    const request = new Request(`http://${input.host ?? "localhost:3000"}/_vitehub/otlp/v1/${input.signal ?? "traces"}`, {
      body,
      duplex: "half",
      headers: { "content-type": "application/json", ...headers },
      method: "POST",
    })
    return handler.fetch(input.remoteAddress ? Object.assign(request, { "~standard": { req: request, res: { headers: new Headers() }, runtime: { clientAddress: input.remoteAddress }, vendor: "test" } }) : request)
  }
  return { invocations, post }
}

const authorized = { authorization: `Bearer ${token}` }

afterEach(() => {
  vi.unstubAllEnvs()
})

describe("observability.otlp.ingest handler", () => {
  it("answers 404 in production when neither a token nor authorize is set", async () => {
    const { invocations, post } = setup()
    expect((await post(capture[0]!)).status).toBe(404)
    expect((await invocations.list()).invocations).toHaveLength(0)
  })

  it("answers 401 without the bearer token and stores nothing", async () => {
    const { invocations, post } = setup({ token })
    expect((await post(capture[0]!)).status).toBe(401)
    expect((await post(capture[0]!, { authorization: `Bearer ${token}x` })).status).toBe(401)
    expect((await invocations.list()).invocations).toHaveLength(0)
  })

  it("rejects traces when the Invocation journal is disabled", async () => {
    const { post } = setup({ token })
    const journal = installConsoleInvocations(process.cwd())
    expect((await post(capture[0]!, authorized)).status).toBe(409)
    expect((await journal.list()).invocations).toHaveLength(0)
  })

  it("stores the Claude Code capture once, however often it arrives", async () => {
    const { invocations, post } = setup({ token })
    for (const line of [...capture, ...capture]) {
      const response = await post(line, authorized)
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({})
    }
    const ids = [...new Set(traceIds)].map(id => `otlp_${id}`).sort()
    expect((await invocations.list({ limit: 50 })).invocations.map(run => run.id).sort()).toEqual(ids)
    const run = await invocations.get(ids[0]!)
    expect(run?.origin).toBe("otlp")
    expect(run?.observations?.length).toBeGreaterThan(0)
  })

  it("accepts the token from VITEHUB_OTLP_INGEST_TOKEN", async () => {
    vi.stubEnv("VITEHUB_OTLP_INGEST_TOKEN", token)
    const { post } = setup()
    expect((await post(capture[0]!)).status).toBe(401)
    expect((await post(capture[0]!, authorized)).status).toBe(200)
  })

  it("lets authorize decide when it is the only check", async () => {
    const { post } = setup({ authorize: request => request.headers.get("x-key") === "ok" })
    expect((await post(capture[0]!)).status).toBe(401)
    expect((await post(capture[0]!, { "x-key": "ok" })).status).toBe(200)
  })

  it("answers 413 for a body above maxBytes while it streams", async () => {
    const { invocations, post } = setup({ maxBytes: 1024, token })
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new TextEncoder().encode(" ".repeat(600)))
      },
    })
    expect((await post(stream, authorized)).status).toBe(413)
    expect((await invocations.list()).invocations).toHaveLength(0)
  })

  it("answers 413 for a gzip body that expands past four times maxBytes", async () => {
    const { post } = setup({ maxBytes: 64 * 1024, token })
    const bomb = gzipSync(Buffer.alloc(8 * 1024 * 1024, 32))
    expect(bomb.byteLength).toBeLessThan(64 * 1024)
    expect((await post(bomb, { ...authorized, "content-encoding": "gzip" })).status).toBe(413)
  })

  it("takes a gzip body below the limits", async () => {
    const { invocations, post } = setup({ token })
    expect((await post(gzipSync(capture[0]!), { ...authorized, "content-encoding": "gzip" })).status).toBe(200)
    expect((await invocations.list()).invocations.length).toBeGreaterThan(0)
  })

  it("answers 415 with the fix for protobuf and other content types", async () => {
    const { post } = setup({ token })
    const response = await post(new Uint8Array([10, 0]), { ...authorized, "content-type": "application/x-protobuf" })
    expect(response.status).toBe(415)
    expect(await response.json()).toMatchObject({ fix: expect.stringContaining("OTEL_EXPORTER_OTLP_PROTOCOL=http/json") })
    expect((await post(capture[0]!, { ...authorized, "content-type": "text/plain" })).status).toBe(415)
  })

  it("answers 400 for a body that is not OTLP JSON", async () => {
    const { post } = setup({ token })
    expect((await post("{", authorized)).status).toBe(400)
    expect((await post("{}", authorized)).status).toBe(400)
  })

  it("discards logs and metrics with 200 and an empty object", async () => {
    const { invocations, post } = setup({ token })
    for (const signal of ["logs", "metrics"]) {
      const response = await post("{\"resourceLogs\":[]}", authorized, { signal })
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({})
    }
    expect((await post("{}", {}, { signal: "logs" })).status).toBe(401)
    expect((await invocations.list()).invocations).toHaveLength(0)
  })

  describe("in development", () => {
    it("takes a loopback request without a token", async () => {
      const { invocations, post } = setup({}, true)
      expect((await post(capture[0]!, {}, { remoteAddress: "127.0.0.1" })).status).toBe(200)
      expect((await invocations.list()).invocations.length).toBeGreaterThan(0)
    })

    it("refuses a request that names another host, or comes from another address", async () => {
      const { post } = setup({}, true)
      expect((await post(capture[0]!, {}, { host: "app.example.com", remoteAddress: "127.0.0.1" })).status).toBe(403)
      expect((await post(capture[0]!, {}, { remoteAddress: "203.0.113.9" })).status).toBe(403)
      expect((await post(capture[0]!)).status).toBe(403)
    })

    it("still checks the token when one is set", async () => {
      const { post } = setup({ token }, true)
      expect((await post(capture[0]!, {}, { remoteAddress: "127.0.0.1" })).status).toBe(401)
      expect((await post(capture[0]!, authorized, { remoteAddress: "127.0.0.1" })).status).toBe(200)
    })
  })
})

describe("otlpIngestVitePlugin", () => {
  it("keeps the dev server authorization settings when Vitest starts", async () => {
    const root = await tempDir("otlp-ingest-")
    await otlpIngestVitePlugin({ token }).config({ root })
    await otlpIngestVitePlugin({ token: "test-token" }).config({ root, plugins: [{ name: "vitest:config" }] })
    expect(readFileSync(join(root, ".vitehub/nitro/otlp/ingest.mjs"), "utf8")).toContain(token)
    expect(readFileSync(join(root, ".vitehub/vitest/nitro/otlp/ingest.mjs"), "utf8")).toContain("test-token")
  })

  it("mounts the three routes below the app base and validates options", async () => {
    const config: UserConfig = {}
    await otlpIngestVitePlugin({ path: "/_vitehub/otlp", token }).config(config)
    expect(config.nitro?.handlers?.map(handler => `${handler.method} ${handler.route}`)).toEqual([
      "POST /_vitehub/otlp/v1/traces",
      "POST /_vitehub/otlp/v1/logs",
      "POST /_vitehub/otlp/v1/metrics",
    ])
    await expect(otlpIngestVitePlugin({ path: "otlp/" }).config({})).rejects.toThrow(/path/)
    await expect(otlpIngestVitePlugin({ maxSpans: 513 }).config({})).rejects.toThrow(/maxSpans/)
    await expect(otlpIngestVitePlugin({ authorize: "./missing.ts" }).config({})).rejects.toThrow(/authorize/)
  })
})

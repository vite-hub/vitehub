import { fileURLToPath } from "node:url"

import { build } from "esbuild"
import { Miniflare } from "miniflare"
import { expect, it } from "vitest"

it("serves readable MCP JSON over Worker HTTP when H3 stages route headers", async () => {
  const description = "Read a catalog entry. ".repeat(120)
  const { outputFiles } = await build({
    stdin: {
      resolveDir: fileURLToPath(new URL(".", import.meta.url)),
      contents: `
        import { H3 } from "h3/generic"
        import { serveMcp } from "../../internal/src/runtime/mcp-server.ts"

        const app = new H3()
        app.post("/mcp", (event) => {
          event.res.headers.set("x-frame-options", "DENY")
          return serveMcp(event.req, {
            serverInfo: { name: "fixture", title: "Fixture", version: "1" },
            instructions: "Read the catalog.",
            tools: [{ name: "read", description: ${JSON.stringify(description)}, inputSchema: { type: "object" }, handler: async () => ({ content: [], isError: false }) }],
          })
        })
        export default { fetch: app.fetch }
      `,
    },
    bundle: true,
    format: "esm",
    external: ["node:*"],
    write: false,
  })
  const worker = new Miniflare({
    compatibilityDate: "2026-04-20",
    compatibilityFlags: ["nodejs_compat"],
    modules: true,
    script: outputFiles[0]!.text,
  })
  try {
    const url = new URL("/mcp", await worker.ready)
    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", "accept-encoding": "gzip", "mcp-protocol-version": "2025-11-25" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    })
    expect(response.status).toBe(200)
    expect(response.headers.get("x-frame-options")).toBe("DENY")
    expect(await response.json()).toMatchObject({
      jsonrpc: "2.0",
      id: 1,
      result: { tools: [{ name: "read", description }] },
    })
  }
  finally {
    await worker.dispose()
  }
}, 30_000)

it("continues a call that asks the person in another isolate, with VITEHUB_SECRET only in the Worker bindings", async () => {
  const { outputFiles } = await build({
    stdin: {
      resolveDir: fileURLToPath(new URL(".", import.meta.url)),
      contents: `
        import { serveMcp } from "../../internal/src/runtime/mcp-server.ts"

        const ask = async (_input, call) => {
          const answer = await call.elicit({ message: "Who?", requestedSchema: { type: "object", properties: {} } })
          return { content: [{ type: "text", text: call.anyInstance + " " + answer.action }], isError: false }
        }
        export default {
          fetch(request, env, context) {
            request.runtime = { name: "cloudflare", cloudflare: { env, context } }
            return serveMcp(request, {
              serverInfo: { name: "fixture", title: "Fixture", version: "1" },
              instructions: "Ask.",
              tools: [{ name: "ask", description: "Ask.", inputSchema: { type: "object" }, handler: ask }],
            })
          },
        }
      `,
    },
    bundle: true,
    format: "esm",
    external: ["node:*"],
    write: false,
  })
  const isolate = () => new Miniflare({
    bindings: { VITEHUB_SECRET: "a-test-secret-of-at-least-32-characters" },
    compatibilityDate: "2024-12-01",
    compatibilityFlags: ["nodejs_compat"],
    modules: true,
    script: outputFiles[0]!.text,
  })
  const call = async (worker: Miniflare, params: object) => {
    const response = await worker.dispatchFetch("https://app.example.com/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", "mcp-method": "tools/call", "mcp-name": "ask", "mcp-protocol-version": "2026-07-28" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          ...params,
          _meta: { "io.modelcontextprotocol/clientCapabilities": { elicitation: {} }, "io.modelcontextprotocol/protocolVersion": "2026-07-28" },
          name: "ask",
        },
      }),
    })
    const { result } = await response.json() as { result: { requestState?: string, resultType: string } }
    return result
  }
  const first = isolate()
  const second = isolate()
  try {
    const { requestState, resultType } = await call(first, {})
    expect(resultType).toBe("input_required")
    expect(await call(second, { inputResponses: { "question-1": { action: "decline" } }, requestState })).toMatchObject({
      content: [{ text: "true decline" }],
      resultType: "complete",
    })
  }
  finally {
    await Promise.all([first.dispose(), second.dispose()])
  }
}, 30_000)

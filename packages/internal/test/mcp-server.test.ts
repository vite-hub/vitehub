import zlib, { brotliDecompressSync, gunzipSync } from "node:zlib"
import { afterEach, describe, expect, it, vi } from "vitest"

import { matchMcpUriTemplate, serveMcp } from "../src/runtime/mcp-server.ts"

import type { McpServer } from "../src/runtime/mcp-server.ts"

const largeText = Array.from({ length: 80 }, (_, index) => `Row ${index}: Configure server primitives across Node and Cloudflare Workers.`).join("\n")

function server(text = largeText): McpServer {
  return {
    serverInfo: { name: "fixture", title: "Fixture", version: "1" },
    instructions: "Use the tools to inspect fixture data.",
    tools: [
      {
        name: "read_text",
        description: "Return text for compression checks.",
        inputSchema: { type: "object" },
        handler: async () => ({ content: [{ type: "text", text }], isError: false }),
      },
      {
        name: "small",
        description: "Return a short string.",
        inputSchema: { type: "object" },
        handler: async () => ({ content: [{ type: "text", text: "ok" }], isError: false }),
      },
    ],
  }
}

function request(method: string, params: Record<string, unknown>, acceptEncoding?: string): Request {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "mcp-protocol-version": "2025-11-25",
  }
  if (acceptEncoding !== undefined) headers["accept-encoding"] = acceptEncoding
  return new Request("https://app.example.com/mcp", {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  })
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe("matchMcpUriTemplate", () => {
  it("reuses the pattern but decodes each URI separately", () => {
    const template = "docs://café.v1/{org}/{+path}"
    expect(matchMcpUriTemplate(template, "docs://caf%C3%A9.v1/a%2Fb/file%20one")).toEqual({ org: "a/b", path: "file one" })
    expect(matchMcpUriTemplate(template, "docs://café.v1//two/three")).toEqual({ org: "", path: "two/three" })
    expect(matchMcpUriTemplate(template, "docs://caféXv1/a/b")).toBeUndefined()
    expect(matchMcpUriTemplate(template, "docs://café.v1/a/%ZZ")).toBeUndefined()
    expect(matchMcpUriTemplate(template, "docs://café.v1/a/")).toEqual({ org: "a", path: "" })
  })

  it("compiles once until 512 other templates displace the entry", () => {
    const compile = vi.spyOn(globalThis, "RegExp")
    const template = "item://{id}"
    matchMcpUriTemplate(template, "item://one")
    matchMcpUriTemplate(template, "item://two")
    expect(compile).toHaveBeenCalledTimes(1)
    for (let i = 0; i < 512; i++) matchMcpUriTemplate(`item://${i}/{id}`, "item://other")
    compile.mockClear()
    const result = matchMcpUriTemplate(template, "item://three")
    expect(compile).toHaveBeenCalledTimes(1)
    expect(result).toEqual({ id: "three" })
  })
})

describe("serveMcp response compression", () => {
  it("leaves large Worker replies unencoded even when Node zlib is available", async () => {
    vi.stubGlobal("navigator", { userAgent: "Cloudflare-Workers" })

    const response = await serveMcp(request("tools/call", { name: "read_text" }, "br, gzip"), server())
    expect(response.headers.get("content-encoding")).toBeNull()
    expect(await response.json()).toEqual({
      jsonrpc: "2.0",
      id: 1,
      result: { content: [{ type: "text", text: largeText }], isError: false },
    })
  })

  it("compresses JSON replies above 1 KB with brotli when br and gzip are accepted", async () => {
    const compress = vi.spyOn(zlib, "brotliCompress")
    const plain = await serveMcp(request("tools/call", { name: "read_text" }), server())
    const plainBytes = new Uint8Array(await plain.arrayBuffer())
    expect(plain.headers.get("content-encoding")).toBeNull()
    expect(plain.headers.get("vary")).toBe("Accept-Encoding")
    expect(plainBytes.byteLength).toBeGreaterThan(1_024)

    const response = await serveMcp(request("tools/call", { name: "read_text" }, "gzip, deflate, br"), server())
    const wireBytes = new Uint8Array(await response.arrayBuffer())
    expect(compress).toHaveBeenCalledOnce()
    expect(response.headers.get("content-encoding")).toBe("br")
    expect(response.headers.get("vary")).toBe("Accept-Encoding")
    expect(response.headers.get("content-type")).toBe("application/json")
    expect(wireBytes.byteLength).toBeLessThan(plainBytes.byteLength / 3)
    expect(JSON.parse(brotliDecompressSync(wireBytes).toString("utf8"))).toEqual({
      jsonrpc: "2.0",
      id: 1,
      result: { content: [{ type: "text", text: largeText }], isError: false },
    })
  })

  it("compresses with gzip when gzip is preferred or br is excluded", async () => {
    const compress = vi.spyOn(zlib, "gzip")
    for (const header of ["gzip", "x-gzip", "br;q=0, gzip;q=1", "br;q=0.5, gzip;q=0.9"]) {
      const response = await serveMcp(request("tools/call", { name: "read_text" }, header), server())
      const wireBytes = new Uint8Array(await response.arrayBuffer())
      expect(compress).toHaveBeenCalled()
      expect(response.headers.get("content-encoding"), header).toBe("gzip")
      expect(response.headers.get("vary"), header).toBe("Accept-Encoding")
      expect(JSON.parse(gunzipSync(wireBytes).toString("utf8"))).toEqual({
        jsonrpc: "2.0",
        id: 1,
        result: { content: [{ type: "text", text: largeText }], isError: false },
      })
    }
  })

  it("leaves responses at or below 1 KB uncompressed", async () => {
    const response = await serveMcp(request("tools/call", { name: "small" }, "br, gzip"), server())
    expect(response.headers.get("content-encoding")).toBeNull()
    expect(response.headers.get("vary")).toBeNull()
    expect(await response.json()).toEqual({
      jsonrpc: "2.0",
      id: 1,
      result: { content: [{ type: "text", text: "ok" }], isError: false },
    })
  })

  it("leaves large responses uncompressed when no supported encoding is accepted", async () => {
    for (const header of [undefined, "identity", "deflate", "br;q=0, gzip;q=0"]) {
      const response = await serveMcp(request("tools/call", { name: "read_text" }, header), server())
      expect(response.headers.get("content-encoding"), header ?? "none").toBeNull()
      expect(response.headers.get("vary"), header ?? "none").toBe("Accept-Encoding")
      expect(await response.json()).toEqual({
        jsonrpc: "2.0",
        id: 1,
        result: { content: [{ type: "text", text: largeText }], isError: false },
      })
    }
  })

  it("falls back to Web CompressionStream gzip when node:zlib is unavailable", async () => {
    vi.spyOn(process, "getBuiltinModule").mockReturnValue(undefined)

    const gzipResponse = await serveMcp(request("tools/call", { name: "read_text" }, "br, gzip"), server())
    const wireBytes = new Uint8Array(await gzipResponse.arrayBuffer())
    expect(gzipResponse.headers.get("content-encoding")).toBe("gzip")
    expect(gzipResponse.headers.get("vary")).toBe("Accept-Encoding")
    expect(JSON.parse(gunzipSync(wireBytes).toString("utf8"))).toEqual({
      jsonrpc: "2.0",
      id: 1,
      result: { content: [{ type: "text", text: largeText }], isError: false },
    })

    const brOnly = await serveMcp(request("tools/call", { name: "read_text" }, "br"), server())
    expect(brOnly.headers.get("content-encoding")).toBeNull()
    expect(brOnly.headers.get("vary")).toBe("Accept-Encoding")
    expect(await brOnly.json()).toEqual({
      jsonrpc: "2.0",
      id: 1,
      result: { content: [{ type: "text", text: largeText }], isError: false },
    })
  })

  it("isolates concurrent stateless tool calls sharing a cached compiled catalog", async () => {
    const shared = server()
    shared.tools = [
      {
        name: "echo",
        description: "Echo input with delay",
        inputSchema: { type: "object", properties: { tag: { type: "string" }, fail: { type: "boolean" } } },
        async handler(input) {
          const tag = String(input.tag)
          await new Promise(resolve => setTimeout(resolve, tag === "slow" ? 20 : 1))
          return {
            content: [{ type: "text", text: tag }],
            isError: input.fail === true,
            _meta: { tag },
          }
        },
      },
    ]
    const makeStateless = (id: number, tag: string, fail: boolean) => new Request("http://site.test/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "mcp-protocol-version": "2026-07-28",
        "mcp-method": "tools/call",
        "mcp-name": "echo",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id,
        method: "tools/call",
        params: {
          name: "echo",
          arguments: { tag, fail },
          _meta: {
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientCapabilities": {},
          },
        },
      }),
    })

    const [slow, fast] = await Promise.all([
      serveMcp(makeStateless(1, "slow", true), shared),
      serveMcp(makeStateless(2, "fast", false), shared),
    ])
    const slowBody = await slow.json()
    const fastBody = await fast.json()
    expect(slowBody.result).toMatchObject({ content: [{ type: "text", text: "slow" }], isError: true })
    expect(slowBody.result._meta).toMatchObject({ tag: "slow" })
    expect(fastBody.result).toMatchObject({ content: [{ type: "text", text: "fast" }], isError: false })
    expect(fastBody.result._meta).toMatchObject({ tag: "fast" })
  })
})

it("updates stateless descriptors when a resolver replaces tools in a reused array", async () => {
  const shared = server()
  if (typeof shared.tools === "function") throw new Error("Expected fixture tools")
  const tools = [...shared.tools]
  shared.tools = async () => tools
  const list = async () => {
    const params = { _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} } }
    const input = request("tools/list", params)
    input.headers.set("mcp-protocol-version", "2026-07-28")
    input.headers.set("mcp-method", "tools/list")
    return (await serveMcp(input, shared)).text()
  }
  expect(await list()).toContain("read_text")
  tools[0] = { ...tools[0]!, name: "replacement" }
  expect(await list()).toContain("replacement")
})

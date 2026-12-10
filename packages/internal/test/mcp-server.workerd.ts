import { serveMcp } from "../src/runtime/mcp-server.ts"

import type { McpServer } from "../src/runtime/mcp-server.ts"

const largeText = Array.from({ length: 60 }, (_, index) => `Section ${index}: Portable MCP server running inside Cloudflare Workers.`).join("\n")

const server: McpServer = {
  serverInfo: { name: "workerd-fixture", title: "Workerd Fixture", version: "1" },
  instructions: "Read fixture entries.",
  tools: [
    {
      name: "read_text",
      description: "Return a large text payload.",
      inputSchema: { type: "object" },
      handler: async () => ({ content: [{ type: "text", text: largeText }], isError: false }),
    },
    {
      name: "small",
      description: "Return a tiny text payload.",
      inputSchema: { type: "object" },
      handler: async () => ({ content: [{ type: "text", text: "ok" }], isError: false }),
    },
  ],
}

function request(name: string, acceptEncoding?: string): Request {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "mcp-protocol-version": "2025-11-25",
  }
  if (acceptEncoding !== undefined) headers["accept-encoding"] = acceptEncoding
  return new Request("https://app.example.com/mcp", {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name } }),
  })
}

async function gunzip(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))
  return await new Response(stream).text()
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe("serveMcp in workerd", () => {
  it("compresses large JSON replies with gzip and supports CompressionStream fallback", async () => {
    const response = await serveMcp(request("read_text", "gzip"), server)
    const wireBytes = new Uint8Array(await response.arrayBuffer())
    expect(response.headers.get("content-encoding")).toBe("gzip")
    expect(response.headers.get("vary")).toBe("Accept-Encoding")
    expect(JSON.parse(await gunzip(wireBytes))).toEqual({
      jsonrpc: "2.0",
      id: 1,
      result: { content: [{ type: "text", text: largeText }], isError: false },
    })

    if (typeof globalThis.process?.getBuiltinModule === "function") {
      vi.spyOn(globalThis.process, "getBuiltinModule").mockReturnValue(undefined)
    }
    const fallback = await serveMcp(request("read_text", "br, gzip"), server)
    const fallbackBytes = new Uint8Array(await fallback.arrayBuffer())
    expect(fallback.headers.get("content-encoding")).toBe("gzip")
    expect(fallback.headers.get("vary")).toBe("Accept-Encoding")
    expect(JSON.parse(await gunzip(fallbackBytes))).toEqual({
      jsonrpc: "2.0",
      id: 1,
      result: { content: [{ type: "text", text: largeText }], isError: false },
    })
  })

  it("leaves unsupported encodings and small payloads uncompressed", async () => {
    if (typeof globalThis.process?.getBuiltinModule === "function") {
      vi.spyOn(globalThis.process, "getBuiltinModule").mockReturnValue(undefined)
    }
    const brOnly = await serveMcp(request("read_text", "br"), server)
    expect(brOnly.headers.get("content-encoding")).toBeNull()
    expect(brOnly.headers.get("vary")).toBe("Accept-Encoding")
    expect(await brOnly.json()).toEqual({
      jsonrpc: "2.0",
      id: 1,
      result: { content: [{ type: "text", text: largeText }], isError: false },
    })

    const small = await serveMcp(request("small", "br, gzip"), server)
    expect(small.headers.get("content-encoding")).toBeNull()
    expect(await small.json()).toEqual({
      jsonrpc: "2.0",
      id: 1,
      result: { content: [{ type: "text", text: "ok" }], isError: false },
    })
  })
})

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

describe("serveMcp in workerd", () => {
  it("leaves large JSON replies unencoded for the Worker HTTP layer", async () => {
    const response = await serveMcp(request("read_text", "br, gzip"), server)
    expect(response.headers.get("content-encoding")).toBeNull()
    expect(await response.json()).toEqual({
      jsonrpc: "2.0",
      id: 1,
      result: { content: [{ type: "text", text: largeText }], isError: false },
    })
  })

  it("leaves small JSON replies unencoded", async () => {
    const small = await serveMcp(request("small", "br, gzip"), server)
    expect(small.headers.get("content-encoding")).toBeNull()
    expect(await small.json()).toEqual({
      jsonrpc: "2.0",
      id: 1,
      result: { content: [{ type: "text", text: "ok" }], isError: false },
    })
  })
})

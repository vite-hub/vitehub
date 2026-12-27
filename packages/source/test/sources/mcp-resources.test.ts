import { readFile } from "node:fs/promises"

import { LATEST_PROTOCOL_VERSION, SUPPORTED_PROTOCOL_VERSIONS } from "@modelcontextprotocol/sdk/types.js"
import { describe, expect, it, vi } from "vitest"

import { mcpResources } from "../../src/mcp.ts"

import type { McpResourceContent, McpResourceDescriptor, McpResourcesClient, McpResourcesTransport } from "../../src/mcp.ts"

type Message = Parameters<McpResourcesTransport["send"]>[0]
const resource = { name: "resource.txt", uri: "file:///mock/resource.txt" }
const initialize = {
  capabilities: { resources: {} },
  protocolVersion: SUPPORTED_PROTOCOL_VERSIONS.at(-1),
  serverInfo: { name: "mock", version: "test" },
}

class ResourceTransport implements McpResourcesTransport {
  onmessage?: McpResourcesTransport["onmessage"]
  onclose?: () => void
  close = vi.fn(async () => this.onclose?.())
  start = vi.fn(async () => {})
  setProtocolVersion = vi.fn()
  messages: Message[] = []
  replies: Record<string, Record<string, unknown>> = {
    initialize,
    "resources/list": { resources: [resource] },
    "resources/read": { contents: [{ text: "hello", uri: resource.uri }] },
  }

  async send(message: Message) {
    this.messages.push(message)
    if (!message.method || message.id === undefined) return
    const progressToken = message.params?._meta?.progressToken
    if (progressToken !== undefined) {
      this.onmessage?.({ jsonrpc: "2.0", method: "notifications/progress", params: { progressToken, progress: 1 } })
      await Promise.resolve()
    }
    const result = this.replies[message.method]
    if (result) this.onmessage?.({ jsonrpc: "2.0", id: message.id, result })
  }
}

function sparseArray<T>(): T[] {
  const values: T[] = []
  values.length = 1
  return values
}

function malformedListClient(response: unknown): McpResourcesClient {
  return {
    async listResources() {
      return response as { nextCursor?: string, resources: McpResourceDescriptor[] }
    },
    async readResource() {
      return { contents: [] }
    },
  }
}

function malformedReadClient(response: unknown): McpResourcesClient {
  return {
    async listResources() {
      return { resources: [{ name: "item.txt", uri: "resource://example/item.txt" }] }
    },
    async readResource() {
      return response as { contents: McpResourceContent[] }
    },
  }
}

function createClient(): McpResourcesClient {
  return {
    serverInfo: { name: "Nuxt", version: "test" },
    async listResources(options) {
      if (!options?.cursor) {
        return {
          nextCursor: "next",
          resources: [{
            description: "Complete list of available Nuxt documentation pages",
            name: "documentation-pages",
            title: "Nuxt documentation pages",
            uri: "resource://nuxt-com/documentation-pages",
          }],
        }
      }
      return {
        resources: [{
          description: "Complete list of Nuxt blog posts",
          name: "blog-posts",
          uri: "resource://nuxt-com/blog-posts",
        }],
      }
    },
    async readResource({ uri }) {
      return {
        contents: [{
          mimeType: "application/json",
          text: JSON.stringify([{ title: uri.includes("blog") ? "Nuxt blog" : "Nuxt docs" }], null, 2),
          uri,
        }],
      }
    },
  }
}

function createRepeatingCursorClient(): McpResourcesClient {
  return {
    serverInfo: { name: "repeating", version: "test" },
    async listResources() {
      return {
        nextCursor: "repeat",
        resources: [{
          name: "resource.txt",
          uri: "resource://repeating/resource.txt",
        }],
      }
    },
    async readResource() {
      return { contents: [{ mimeType: "text/plain", text: "ok", uri: "resource://repeating/resource.txt" }] }
    },
  }
}

function createEmptyCursorClient(): McpResourcesClient {
  return {
    serverInfo: { name: "empty-cursor", version: "test" },
    async listResources(options) {
      if (options?.cursor === undefined) {
        return { nextCursor: "", resources: [{ name: "first.txt", uri: "resource://empty/first.txt" }] }
      }
      return { resources: [{ name: "second.txt", uri: "resource://empty/second.txt" }] }
    },
    async readResource({ uri }) {
      return { contents: [{ mimeType: "text/plain", text: uri, uri }] }
    },
  }
}

describe("mcpResources", () => {
  it("takes the MCP SDK as an optional peer and loads it only when MCP Resources run", async () => {
    const { default: pkg } = await import("../../package.json", { with: { type: "json" } })
    const built = await readFile(new URL("../../dist/mcp.js", import.meta.url), "utf8")

    expect(Object.hasOwn(pkg.dependencies, "@modelcontextprotocol/sdk")).toBe(false)
    expect(pkg.devDependencies?.["@modelcontextprotocol/sdk"]).toBe("catalog:ai")
    expect(pkg.peerDependencies?.["@modelcontextprotocol/sdk"]).toBe("catalog:ai")
    expect(pkg.peerDependenciesMeta?.["@modelcontextprotocol/sdk"]).toEqual({ optional: true })
    expect(built).not.toMatch(/from\s*["']@modelcontextprotocol\//)
  })

  it("lists paginated MCP resources as source paths", async () => {
    const source = mcpResources({ include: "**/*.json", server: createClient() })

    await expect(source.getKeys({ rootDir: "/tmp" })).resolves.toEqual([
      "nuxt-com/documentation-pages.json",
      "nuxt-com/blog-posts.json",
    ])
  })

  it("rejects a repeated pagination cursor", async () => {
    const source = mcpResources({ server: createRepeatingCursorClient() })

    await expect(source.getKeys({ rootDir: "/tmp" })).rejects.toMatchObject({
      code: "SOURCE_FAILED",
      message: "[vitehub] mcpResources server returned the same pagination cursor twice.",
    })
  })

  it("forwards and follows an empty pagination cursor", async () => {
    const source = mcpResources({ server: createEmptyCursorClient() })

    await expect(source.getKeys({ rootDir: "/tmp" })).resolves.toEqual(["empty/first.txt", "empty/second.txt"])
  })

  it("rejects duplicate paths even when the first resource URI is empty", async () => {
    const source = mcpResources({
      path: () => "duplicate.txt",
      server: {
        async listResources() {
          return {
            resources: [
              { name: "first", uri: "" },
              { name: "second", uri: "resource://second" },
            ],
          }
        },
        async readResource({ uri }) {
          return { contents: [{ text: uri, uri }] }
        },
      },
    })

    await expect(source.getKeys({ rootDir: "/tmp" })).rejects.toThrow(
      'mcpResources produced duplicate path "duplicate.txt"',
    )
  })

  it("reads MCP resource contents and metadata", async () => {
    const source = mcpResources({ server: createClient() })

    await expect(source.getItem("nuxt-com/documentation-pages.json", { rootDir: "/tmp" })).resolves.toMatchObject({
      content: JSON.stringify([{ title: "Nuxt docs" }], null, 2),
      mediaType: "application/json",
      metadata: {
        description: "Complete list of available Nuxt documentation pages",
        title: "Nuxt documentation pages",
        uri: "resource://nuxt-com/documentation-pages",
      },
    })
    await expect(source.getMeta?.("nuxt-com/blog-posts.json", { rootDir: "/tmp" })).resolves.toMatchObject({
      mimeType: "application/json",
      uri: "resource://nuxt-com/blog-posts",
    })
  })

  it("omits absent metadata fields so resources survive JSON persistence", async () => {
    const source = mcpResources({ server: createClient() })
    const item = await source.getItem("nuxt-com/blog-posts.json", { rootDir: "/tmp" })

    expect(item?.metadata).toEqual({
      description: "Complete list of Nuxt blog posts",
      name: "blog-posts",
      serverResourceCount: 1,
      uri: "resource://nuxt-com/blog-posts",
    })
    expect(JSON.parse(JSON.stringify(item?.metadata))).toStrictEqual(item?.metadata)
  })

  it("filters resources and supports custom paths", async () => {
    const source = mcpResources({
      ignore: "**/blog-posts.json",
      path: resource => `mcp/${resource.name}.json`,
      server: createClient(),
    })

    await expect(source.getKeys({ rootDir: "/tmp" })).resolves.toEqual([
      "mcp/documentation-pages.json",
    ])
  })

  it("does not read resources excluded by ignore before key filtering", async () => {
    const readResource = vi.fn(async () => {
      throw new Error("excluded resource must not be read")
    })
    const source = mcpResources({
      ignore: "**",
      server: {
        async listResources() {
          return { resources: [{ name: "secret", uri: "resource://example/secret" }] }
        },
        readResource,
      },
    })

    await expect(source.getKeys({ rootDir: "/tmp" })).resolves.toEqual([])
    expect(readResource).not.toHaveBeenCalled()
  })

  it("does not guess inferred MIME extensions before reading resources", async () => {
    const readResource = vi.fn(async () => ({
      contents: [{ mimeType: "application/json", text: "{}", uri: "resource://example/config" }],
    }))
    const source = mcpResources({
      ignore: "**/*.json",
      server: {
        async listResources() {
          return { resources: [{ name: "config", uri: "resource://example/config" }] }
        },
        readResource,
      },
    })

    await expect(source.getKeys({ rootDir: "/tmp" })).resolves.toEqual([])
    expect(readResource).toHaveBeenCalledOnce()
  })

  it("does not treat an extensionless ignore as the final inferred path", async () => {
    const source = mcpResources({
      ignore: "example/config",
      server: {
        async listResources() {
          return { resources: [{ name: "config", uri: "resource://example/config" }] }
        },
        async readResource() {
          return { contents: [{ mimeType: "application/json", text: "{}", uri: "resource://example/config" }] }
        },
      },
    })

    await expect(source.getKeys({ rootDir: "/tmp" })).resolves.toEqual(["example/config.json"])
  })

  it("negotiates the server version, lists and reads resources, and closes the transport", async () => {
    const transport = new ResourceTransport()
    const onprogress = vi.fn()
    const source = mcpResources({ server: { transport }, request: { onprogress } })

    await expect(source.getItem("mock/resource.txt", { rootDir: "/tmp" })).resolves.toMatchObject({ content: "hello" })
    expect(transport.messages).toMatchObject([
      { method: "initialize", params: {
        protocolVersion: LATEST_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "vitehub-source", version: "0.0.1" },
      } },
      { method: "notifications/initialized" },
      { method: "resources/list" },
      { method: "resources/read", params: { uri: resource.uri } },
    ])
    expect(transport.setProtocolVersion).toHaveBeenCalledWith(initialize.protocolVersion)
    expect(onprogress).toHaveBeenCalledTimes(2)
    expect(transport.close).toHaveBeenCalledOnce()
  })

  it.each(["json", "stream"])("reads resources after %s discovery without a session", async (format) => {
    const methods: string[] = []
    const fetch = async (_url: string | URL, init?: RequestInit) => {
      const { id, method, params } = JSON.parse(String(init?.body))
      const headers = new Headers(init?.headers)
      methods.push(method)
      expect(headers.get("mcp-method")).toBe(method)
      expect(headers.get("mcp-protocol-version")).toBe("2026-07-28")
      expect(params._meta["io.modelcontextprotocol/protocolVersion"]).toBe("2026-07-28")
      if (method === "resources/read") expect(headers.get("mcp-name")).toBe(resource.uri)
      const result = method === "server/discover"
        ? { capabilities: initialize.capabilities, supportedVersions: ["2026-07-28"], _meta: { "io.modelcontextprotocol/serverInfo": initialize.serverInfo } }
        : method === "resources/list" ? { resources: [resource] } : { contents: [{ text: "hello", uri: resource.uri }] }
      if (format === "stream" && method === "server/discover") {
        const reply = JSON.stringify({ jsonrpc: "2.0", id, result })
        return new Response(`: ping\r\n\r\ndata: ${reply}\r\n\r\n`, { headers: { "content-type": "Text/Event-Stream; charset=utf-8" } })
      }
      return Response.json({ jsonrpc: "2.0", id, result })
    }
    const source = mcpResources({ server: { transport: { url: "https://example.com/mcp", fetch } } })
    await expect(source.getItem("mock/resource.txt", { rootDir: "/tmp" })).resolves.toMatchObject({ content: "hello" })
    expect(methods).toEqual(["server/discover", "resources/list", "resources/read"])
  })

  it("resumes only the first resource page before fetching the next page and reading", async () => {
    const tokens: string[] = []
    const methods: string[] = []
    const fetch = async (_url: string | URL, init?: RequestInit) => {
      if (init?.method === "GET") {
        methods.push("resume")
        const headers = new Headers(init.headers)
        expect(headers.get("last-event-id")).toBe("cursor")
        expect(headers.get("mcp-protocol-version")).toBe("2026-07-28")
        const reply = JSON.stringify({ jsonrpc: "2.0", id: 42, result: { resources: [], nextCursor: "next" } })
        return new Response(`data: ${reply}\n\n`, { headers: { "content-type": "text/event-stream" } })
      }
      const { id, method, params } = JSON.parse(String(init?.body))
      methods.push(method)
      if (method === "resources/list") {
        expect(params.cursor).toBe("next")
        return Response.json({ jsonrpc: "2.0", id, result: { resources: [resource] } })
      }
      if (method === "resources/read") {
        const reply = JSON.stringify({ jsonrpc: "2.0", id, result: { contents: [{ text: "hello", uri: resource.uri }] } })
        return new Response(`id: read-token\ndata: ${reply}\n\n`, { headers: { "content-type": "text/event-stream" } })
      }
      expect(method).toBe("server/discover")
      const result = { capabilities: initialize.capabilities, supportedVersions: ["2026-07-28"] }
      return Response.json({ jsonrpc: "2.0", id, result }, { headers: { "content-type": "Application/JSON; charset=utf-8" } })
    }
    const source = mcpResources({ server: { transport: { url: "https://example.com/mcp", fetch } }, request: { resumptionToken: "cursor", onresumptiontoken: token => tokens.push(token) } })
    await expect(source.getItem("mock/resource.txt", { rootDir: "/tmp" })).resolves.toMatchObject({ content: "hello" })
    expect(tokens).toEqual([])
    expect(methods).toEqual(["server/discover", "resume", "resources/list", "resources/read"])
  })

  it.each([-32601, -32600, -32000, "legacy versions"])("initializes an HTTP session after discovery reports %s", async (reason) => {
    const methods: string[] = []
    const fetch = async (_url: string | URL, init?: RequestInit) => {
      if (init?.method === "GET") return new Response(null, { status: 405 })
      const { id, method, params } = JSON.parse(String(init?.body))
      methods.push(method)
      if (method === "server/discover") {
        return typeof reason === "number"
          ? Response.json({ jsonrpc: "2.0", id, error: { code: reason, message: "Discovery unavailable" } })
          : Response.json({ jsonrpc: "2.0", id, result: { supportedVersions: [LATEST_PROTOCOL_VERSION], capabilities: initialize.capabilities } })
      }
      const headers = new Headers(init?.headers)
      expect(headers.has("mcp-method")).toBe(false)
      expect(headers.get("mcp-protocol-version")).not.toBe("2026-07-28")
      if (method === "initialize") {
        expect(params.protocolVersion).toBe(LATEST_PROTOCOL_VERSION)
        return Response.json({ jsonrpc: "2.0", id, result: initialize }, { headers: { "mcp-session-id": "legacy" } })
      }
      expect(headers.get("mcp-session-id")).toBe("legacy")
      if (method === "notifications/initialized") return new Response(null, { status: 202 })
      return Response.json({ jsonrpc: "2.0", id, result: { resources: [resource] } })
    }
    const source = mcpResources({ server: { transport: { url: "https://example.com/mcp", fetch } } })
    await expect(source.getKeys({ rootDir: "/tmp" })).resolves.toEqual(["mock/resource.txt"])
    expect(methods).toEqual(["server/discover", "initialize", "notifications/initialized", "resources/list"])
  })

  it("resumes HTTP sessions without another handshake", async () => {
    const fetch = vi.fn(async (_url: string | URL, init?: RequestInit) => {
      expect(new Headers(init?.headers).get("mcp-session-id")).toBe("existing")
      const message = JSON.parse(String(init?.body))
      expect(message.method).toBe("resources/list")
      return Response.json({ jsonrpc: "2.0", id: message.id, result: { resources: [resource] } })
    })
    const source = mcpResources({ server: { transport: { url: "https://example.com/mcp", sessionId: "existing", fetch } } })

    await expect(source.getKeys({ rootDir: "/tmp" })).resolves.toEqual(["mock/resource.txt"])
    expect(fetch).toHaveBeenCalledOnce()
  })

  it("closes the transport when startup fails", async () => {
    const transport = new ResourceTransport()
    const connectError = new Error("connect failed")
    transport.start.mockRejectedValueOnce(connectError)
    const source = mcpResources({ server: { transport } })

    await expect(source.getKeys({ rootDir: "/tmp" })).rejects.toBe(connectError)
    expect(transport.close).toHaveBeenCalledOnce()
  })

  it("preserves the SDK error when a server selects an unsupported protocol version", async () => {
    const transport = new ResourceTransport()
    transport.replies.initialize = { ...initialize, protocolVersion: "unsupported" }
    const source = mcpResources({ server: { transport } })

    const pending = source.getKeys({ rootDir: "/tmp" })
    await expect(pending).rejects.toMatchObject({
      constructor: Error,
      message: "Server's protocol version is not supported: unsupported",
      cause: { code: "SOURCE_FAILED" },
    })
    await expect(pending).rejects.not.toHaveProperty("code")
    expect(transport.close).toHaveBeenCalledOnce()
  })

  it.each([
    ["initialize", { ...initialize, serverInfo: {} }, /serverInfo/],
    ["resources/list", { resources: [null] }, /resources/],
    ["resources/read", { contents: [{ uri: resource.uri, text: false }] }, /contents/],
  ] as const)("validates %s replies and closes the transport", async (method, result, error) => {
    const transport = new ResourceTransport()
    transport.replies[method] = result
    const source = mcpResources({ server: { transport } })

    await expect(source.getItem("mock/resource.txt", { rootDir: "/tmp" })).rejects.toThrow(error)
    expect(transport.close).toHaveBeenCalledOnce()
  })

  it("passes Source cancellation to requests without closing caller-owned clients", async () => {
    const controller = new AbortController()
    const reason = new Error("source canceled")
    const close = vi.fn()
    let requestSignal: AbortSignal | undefined
    let requestStarted!: () => void
    const started = new Promise<void>(resolve => requestStarted = resolve)
    const source = mcpResources({
      server: {
        close,
        listResources(_options, request) {
          requestSignal = request?.signal
          requestStarted()
          return new Promise((resolve, reject) => {
            requestSignal?.addEventListener("abort", () => reject(requestSignal?.reason), { once: true })
          })
        },
        async readResource() {
          return { contents: [] }
        },
      },
    })

    const pending = source.getKeys({ signal: controller.signal, rootDir: "/tmp" })
    await started
    controller.abort(reason)

    await expect(pending).rejects.toBe(reason)
    expect(requestSignal?.aborted).toBe(true)
    expect(close).not.toHaveBeenCalled()
  })

  it("closes an owned MCP client before it reports Source cancellation", async () => {
    const reason = new Error("source canceled")
    const controller = new AbortController()
    const order: string[] = []
    const transport = new ResourceTransport()
    delete transport.replies["resources/list"]
    transport.close.mockImplementation(async () => {
      await Promise.resolve()
      order.push("close")
    })
    const source = mcpResources({ server: { transport } })

    const pending = source.getKeys({ signal: controller.signal, rootDir: "/tmp" }).catch((error) => {
      order.push("rejected")
      return error
    })
    await vi.waitFor(() => expect(transport.messages.at(-1)?.method).toBe("resources/list"))
    const requestId = transport.messages.at(-1)?.id
    controller.abort(reason)

    await expect(pending).resolves.toBe(reason)
    expect(transport.messages.at(-1)).toMatchObject({ method: "notifications/cancelled", params: { requestId } })
    expect(order).toEqual(["close", "rejected"])
  })

  it("rejects malformed base64 resource content", async () => {
    const source = mcpResources({
      server: {
        async listResources() {
          return {
            resources: [{
              mimeType: "application/octet-stream",
              name: "payload",
              uri: "resource://example/payload",
            }],
          }
        },
        async readResource() {
          return { contents: [{ blob: "not-base64!", mimeType: "application/octet-stream", uri: "resource://example/payload" }] }
        },
      },
    })

    await expect(source.getItem("example/payload.bin", { rootDir: "/tmp" })).rejects.toThrow(/invalid readResource response/i)
  })

  it.each([
    { resources: undefined },
    { resources: sparseArray() },
    { resources: [undefined] },
    { resources: [{ name: "item.txt" }] },
    { resources: [{ mimeType: 42, name: "item.txt", uri: "resource://example/item.txt" }] },
    { resources: [], nextCursor: null },
  ])("rejects malformed listResources responses", async response => {
    const source = mcpResources({ server: malformedListClient(response) })

    await expect(source.getKeys({ rootDir: "/tmp" })).rejects.toThrow(/invalid listResources response/i)
  })

  it.each([
    { title: 42 },
    { description: [] },
    { size: "large" },
    { size: Number.NaN },
    { _meta: [] },
    { _meta: new Date("2026-10-08T00:00:00Z") },
    { _meta: new Map([["custom", true]]) },
    { _meta: new Set(["custom"]) },
    { annotations: null },
    { annotations: { audience: ["system"] } },
    { annotations: { audience: sparseArray() } },
    { annotations: { lastModified: 42 } },
    { annotations: { priority: "high" } },
    { annotations: { priority: -1 } },
    { annotations: { priority: 2 } },
    { annotations: { lastModified: "yesterday" } },
    { annotations: { lastModified: "2026-02-30T00:00:00Z" } },
    { annotations: { lastModified: "2026-10-08T00:00:00" } },
    { icons: {} },
    { icons: sparseArray() },
    { icons: [null] },
    { icons: [{ src: 42 }] },
    { icons: [{ src: "icon.svg", mimeType: 42 }] },
    { icons: [{ src: "icon.svg", sizes: [42] }] },
    { icons: [{ src: "icon.svg", sizes: sparseArray() }] },
    { icons: [{ src: "icon.svg", theme: "blue" }] },
    Object.create({ title: "inherited" }),
  ])("rejects malformed descriptor metadata before calling the path mapper", async metadata => {
    const resource = Object.assign(metadata, { name: "item.txt", uri: "resource://example/item.txt" })
    const path = vi.fn((resource: McpResourceDescriptor) => resource.title?.toLowerCase() ?? resource.name)
    const source = mcpResources({ path, server: malformedListClient({ resources: [resource] }) })

    await expect(source.getKeys({ rootDir: "/tmp" })).rejects.toThrow(/invalid listResources response/i)
    expect(path).not.toHaveBeenCalled()
  })

  it("preserves valid optional descriptor metadata for the path mapper", async () => {
    const resource: McpResourceDescriptor = {
      _meta: { custom: true },
      annotations: { audience: ["assistant", "user"], lastModified: "2026-10-08T00:00:00Z", priority: 0.5 },
      description: "Resource description",
      icons: [{ mimeType: "image/svg+xml", sizes: ["any"], src: "icon.svg", theme: "dark" }],
      mimeType: "text/plain",
      name: "item.txt",
      size: 12,
      title: "Item.txt",
      uri: "resource://example/item.txt",
    }
    const path = vi.fn((resource: McpResourceDescriptor) => resource.title?.toLowerCase())
    const source = mcpResources({ path, server: malformedListClient({ resources: [resource] }) })

    await expect(source.getKeys({ rootDir: "/tmp" })).resolves.toEqual(["item.txt"])
    expect(path).toHaveBeenCalledWith(resource)
  })

  it.each([
    { lastModified: "2026-10-08T00:00:00Z", priority: 0 },
    { lastModified: "2026-10-08T02:00:00+02:00", priority: 1 },
  ])("preserves valid annotation limits and timestamps", async annotations => {
    const resource = { annotations, name: "item.txt", uri: "resource://example/item.txt" }
    const path = vi.fn((resource: McpResourceDescriptor) => resource.name)
    const source = mcpResources({ path, server: malformedListClient({ resources: [resource] }) })

    await expect(source.getKeys({ rootDir: "/tmp" })).resolves.toEqual(["item.txt"])
    expect(path).toHaveBeenCalledWith(resource)
  })

  it("accepts own undefined optional descriptor metadata", async () => {
    const resource = {
      _meta: undefined,
      annotations: { audience: undefined, lastModified: undefined, priority: undefined },
      description: undefined,
      icons: [{ mimeType: undefined, sizes: undefined, src: "icon.svg", theme: undefined }],
      mimeType: undefined,
      name: "item.txt",
      size: undefined,
      title: undefined,
      uri: "resource://example/item.txt",
    }
    const path = vi.fn((resource: McpResourceDescriptor) => resource.name)
    const source = mcpResources({ path, server: malformedListClient({ resources: [resource], nextCursor: undefined }) })

    await expect(source.getKeys({ rootDir: "/tmp" })).resolves.toEqual(["item.txt"])
    expect(path).toHaveBeenCalledWith(resource)
  })

  it("accepts own undefined optional content metadata", async () => {
    const source = mcpResources({ server: malformedReadClient({
      contents: [{ _meta: undefined, mimeType: undefined, text: "valid", uri: "resource://example/item.txt" }],
    }) })

    await expect(source.getItem("example/item.txt", { rootDir: "/tmp" })).resolves.toMatchObject({ content: "valid" })
  })

  it.each(["not-base64", "A", "YWJj==="])("rejects invalid base64 before multi-content serialization: %s", async blob => {
    const source = mcpResources({ server: malformedReadClient({ contents: [
      { blob, uri: "resource://example/item.txt" },
      { text: "second", uri: "resource://example/item.txt" },
    ] }) })

    await expect(source.getItem("example/item.txt", { rootDir: "/tmp" })).rejects.toThrow(/invalid readResource response/i)
  })

  it("preserves valid base64 in multi-content serialization", async () => {
    const contents = [
      { blob: "YWJj", uri: "resource://example/item.txt" },
      { text: "second", uri: "resource://example/item.txt" },
    ]
    const source = mcpResources({ server: malformedReadClient({ contents }) })

    await expect(source.getItem("example/item.txt", { rootDir: "/tmp" })).resolves.toMatchObject({ content: JSON.stringify(contents, null, 2) })
  })

  it.each([
    { contents: undefined },
    { contents: sparseArray() },
    { contents: [undefined] },
    { contents: [{ uri: "resource://example/item.txt" }] },
    { contents: [{ blob: undefined, text: "valid", uri: "resource://example/item.txt" }] },
    { contents: [{ blob: 42, text: "valid", uri: "resource://example/item.txt" }] },
    { contents: [{ blob: "AAAA", text: "both", uri: "resource://example/item.txt" }] },
    { contents: [{ mimeType: 42, text: "valid", uri: "resource://example/item.txt" }] },
  ])("rejects malformed readResource responses", async response => {
    const source = mcpResources({ server: malformedReadClient(response) })

    await expect(source.getItem("example/item.txt", { rootDir: "/tmp" })).rejects.toThrow(/invalid readResource response/i)
  })

  it.each([
    { _meta: [] },
    { _meta: null },
    { _meta: "invalid" },
    { _meta: new Date("2026-10-08T00:00:00Z") },
    { _meta: new Map([["custom", true]]) },
    { _meta: new Set(["custom"]) },
    Object.create({ _meta: { inherited: true } }),
  ])("rejects malformed content metadata before serializing multiple contents", async metadata => {
    const content = Object.assign(metadata, { text: "first", uri: "resource://example/item.txt" })
    const source = mcpResources({ server: malformedReadClient({
      contents: [content, { text: "second", uri: "resource://example/second.txt" }],
    }) })

    await expect(source.getItem("example/item.txt", { rootDir: "/tmp" })).rejects.toThrow(/invalid readResource response/i)
  })

  it("preserves valid content metadata when serializing multiple contents", async () => {
    const contents = [
      { _meta: { custom: true }, text: "first", uri: "resource://example/item.txt" },
      { text: "second", uri: "resource://example/second.txt" },
    ]
    const source = mcpResources({ server: malformedReadClient({ contents }) })

    await expect(source.getItem("example/item.txt", { rootDir: "/tmp" })).resolves.toMatchObject({ content: JSON.stringify(contents, null, 2) })
  })

  it("rejects inherited MCP response members", async () => {
    const descriptor = Object.create({ name: "item.txt", uri: "resource://example/item.txt" })
    const inheritedResources = Object.create({ resources: [descriptor] })
    const listSource = mcpResources({ server: malformedListClient(inheritedResources) })
    await expect(listSource.getKeys({ rootDir: "/tmp" })).rejects.toThrow(/invalid listResources response/i)

    const inheritedMimeDescriptor = Object.assign(Object.create({ mimeType: 42 }), {
      name: "item.txt",
      uri: "resource://example/item.txt",
    })
    const mimeSource = mcpResources({ server: malformedListClient({ resources: [inheritedMimeDescriptor] }) })
    await expect(mimeSource.getKeys({ rootDir: "/tmp" })).rejects.toThrow(/invalid listResources response/i)

    const content = Object.assign(Object.create({ uri: "resource://example/item.txt" }), { text: "valid" })
    const inheritedContents = Object.create({ contents: [content] })
    const readSource = mcpResources({ server: malformedReadClient(inheritedContents) })
    await expect(readSource.getItem("example/item.txt", { rootDir: "/tmp" })).rejects.toThrow(/invalid readResource response/i)
  })

  it("rejects inherited pagination cursors instead of truncating the resource list", async () => {
    const page = Object.assign(Object.create({ nextCursor: "second-page" }), {
      resources: [{ name: "first.txt", uri: "resource://example/first.txt" }],
    })
    const source = mcpResources({ server: malformedListClient(page) })

    await expect(source.getKeys({ rootDir: "/tmp" })).rejects.toThrow(/invalid listResources response/i)
  })

  it("rejects inherited MCP client and transport discriminators", async () => {
    const inheritedClient = Object.create({
      listResources: async () => ({ resources: [] }),
      readResource: async () => ({ contents: [] }),
    })
    const clientSource = mcpResources({ server: inheritedClient })
    await expect(clientSource.getKeys({ rootDir: "/tmp" })).rejects.toThrow(/must resolve to an MCP client or MCP client config/i)

    const inheritedConfig = Object.create({ constructor: 0, transport: { url: "not-a-url" } })
    const configSource = mcpResources({ server: inheritedConfig })
    await expect(configSource.getKeys({ rootDir: "/tmp" })).rejects.toThrow(/must resolve to an MCP client or MCP client config/i)

    const inheritedTransport = Object.create({ url: "https://example.com/mcp" })
    const nestedConfigSource = mcpResources({ server: { transport: inheritedTransport } })
    await expect(nestedConfigSource.getKeys({ rootDir: "/tmp" })).rejects.toThrow(/must resolve to an MCP client or MCP client config/i)

    const inheritedTransportType = Object.create({ type: "sse" })
    Object.assign(inheritedTransportType, { url: "https://example.com/mcp" })
    const inheritedTypeSource = mcpResources({ server: { transport: inheritedTransportType } })
    await expect(inheritedTypeSource.getKeys({ rootDir: "/tmp" })).rejects.toThrow(/must resolve to an MCP client or MCP client config/i)

    const inheritedOptions = Object.create({ server: createClient() })
    expect(() => mcpResources(inheritedOptions)).toThrow(/requires an MCP server/i)
  })

  it("rejects inherited MCP content discriminators", async () => {
    const content = Object.assign(Object.create({ blob: "not-base64" }), { uri: "resource://example/item" })
    const source = mcpResources({
      server: {
        async listResources() {
          return { resources: [{ name: "item", uri: content.uri }] }
        },
        async readResource() {
          return { contents: [content] }
        },
      },
    })

    await expect(source.getItem("example/item", { rootDir: "/tmp" })).rejects.toThrow(/invalid readResource response/i)
  })

  it("rejects inherited capabilities on forged class prototypes", async () => {
    function ForgedClient() {}
    const listResources = vi.fn(async () => ({ resources: [] }))
    ForgedClient.prototype = {
      constructor: ForgedClient,
      listResources,
      readResource: vi.fn(async () => ({ contents: [] })),
    }
    ForgedClient.toString = () => "class ForgedClient {}"
    const clientSource = mcpResources({ server: Object.create(ForgedClient.prototype) })
    await expect(clientSource.getKeys({ rootDir: "/tmp" })).rejects.toThrow(/must resolve to an MCP client or MCP client config/i)
    expect(listResources).not.toHaveBeenCalled()

    function ForgedTransport() {}
    const start = vi.fn()
    ForgedTransport.prototype = { close: vi.fn(), constructor: ForgedTransport, send: vi.fn(), start }
    const transportSource = mcpResources({ server: { transport: Object.create(ForgedTransport.prototype) } })
    await expect(transportSource.getKeys({ rootDir: "/tmp" })).rejects.toThrow(/must resolve to an MCP client or MCP client config/i)
    expect(start).not.toHaveBeenCalled()

    function ForgedConfig() {}
    ForgedConfig.prototype = { constructor: ForgedConfig, transport: { url: "not-a-url" } }
    const configSource = mcpResources({ server: Object.create(ForgedConfig.prototype) })
    await expect(configSource.getKeys({ rootDir: "/tmp" })).rejects.toThrow(/must resolve to an MCP client or MCP client config/i)
  })

  it("accepts MCP clients implemented with class methods", async () => {
    class ClassClient {
      async listResources() {
        return { resources: [{ name: "item", uri: "resource://example/item" }] }
      }

      async readResource() {
        return { contents: [{ text: "class client", uri: "resource://example/item" }] }
      }
    }

    const source = mcpResources({ server: new ClassClient() })
    await expect(source.getItem("example/item", { rootDir: "/tmp" })).resolves.toMatchObject({ content: "class client" })
  })

  it("reads untyped resources with bounded concurrency while keeping original order and duplicate parity", async () => {
    const resources = Array.from({ length: 24 }, (_, index) => ({
      name: `doc-${String(index).padStart(2, "0")}`,
      uri: `resource://example/doc-${String(index).padStart(2, "0")}`,
    }))
    let inFlight = 0
    let maxInFlight = 0
    const source = mcpResources({
      server: {
        async listResources() {
          return { resources }
        },
        async readResource({ uri }) {
          inFlight++
          if (inFlight > maxInFlight) maxInFlight = inFlight
          const index = Number(uri.split("-").at(-1))
          await new Promise(resolve => setTimeout(resolve, (24 - index) % 5 + 2))
          inFlight--
          return { contents: [{ mimeType: "application/json", text: `{"index":${index}}`, uri }] }
        },
      },
    })

    const keys = await source.getKeys({ rootDir: "/tmp" })
    expect(maxInFlight).toBeGreaterThan(1)
    expect(maxInFlight).toBeLessThanOrEqual(8)
    expect(keys).toEqual(resources.map(resource => `example/${resource.name}.json`))

    const duplicateSource = mcpResources({
      server: {
        async listResources() {
          return {
            resources: [
              { name: "first", uri: "resource://example/same?v=1" },
              { name: "second", uri: "resource://example/same?v=2" },
              { name: "third", uri: "resource://example/same?v=3" },
            ],
          }
        },
        async readResource({ uri }) {
          await new Promise(resolve => setTimeout(resolve, uri.endsWith("3") ? 1 : uri.endsWith("2") ? 10 : 20))
          return { contents: [{ mimeType: "application/json", text: "{}", uri }] }
        },
      },
    })
    await expect(duplicateSource.getKeys({ rootDir: "/tmp" })).rejects.toThrow(
      'mcpResources produced duplicate path "example/same.json" for "resource://example/same?v=1" and "resource://example/same?v=2".',
    )
  })

  it("caches the entry map per SourceContext so getMeta does 0 RPCs and getItem skips re-listing", async () => {
    const listResources = vi.fn(async (params?: { cursor?: string }) => {
      if (!params?.cursor) {
        return {
          nextCursor: "page-2",
          resources: [
            { description: "First", mimeType: "text/markdown", name: "a.md", uri: "resource://docs/a.md" },
          ],
        }
      }
      return {
        resources: [
          { description: "Second", mimeType: "text/markdown", name: "b.md", uri: "resource://docs/b.md" },
        ],
      }
    })
    const readResource = vi.fn(async ({ uri }: { uri: string }) => ({
      contents: [{ mimeType: "text/markdown", text: `content:${uri}`, uri }],
    }))
    const source = mcpResources({ server: { listResources, readResource } })
    const ctx = { rootDir: "/tmp" }

    await expect(source.getKeys(ctx)).resolves.toEqual(["docs/a.md", "docs/b.md"])
    expect(listResources).toHaveBeenCalledTimes(2)
    expect(readResource).not.toHaveBeenCalled()

    await expect(source.getMeta?.("docs/a.md", ctx)).resolves.toMatchObject({ description: "First", uri: "resource://docs/a.md" })
    await expect(source.getMeta?.("docs/b.md", ctx)).resolves.toMatchObject({ description: "Second", uri: "resource://docs/b.md" })
    await expect(source.getMeta?.("docs/missing.md", ctx)).resolves.toBeUndefined()
    expect(listResources).toHaveBeenCalledTimes(2)
    expect(readResource).not.toHaveBeenCalled()

    await expect(source.getItem("docs/a.md", ctx)).resolves.toMatchObject({ content: "content:resource://docs/a.md" })
    await expect(source.getItem("docs/b.md", ctx)).resolves.toMatchObject({ content: "content:resource://docs/b.md" })
    expect(listResources).toHaveBeenCalledTimes(2)
    expect(readResource).toHaveBeenCalledTimes(2)
  })

  it("retries empty MCP resource reads during type detection in the same context", async () => {
    const uri = "resource://docs/guide"
    const listResources = async () => ({ resources: [{ name: "guide", uri }] })
    let available = false
    const readResource = async () => ({
      contents: available ? [{ mimeType: "text/markdown", text: "# Guide", uri }] : [],
    })
    const source = mcpResources({ server: { listResources, readResource } })
    const ctx = { rootDir: "/tmp" }

    await expect(source.getItems?.(ctx)).rejects.toThrow("could not read resource")
    available = true
    await expect(source.getItem("docs/guide.md", ctx)).resolves.toMatchObject({ content: "# Guide" })
    await expect(source.getItems?.(ctx)).resolves.toMatchObject([{ key: "docs/guide.md" }])
  })

  it("reuses untyped resource contents cached during mimeType detection across getKeys, getMeta, and getItem", async () => {
    const listResources = vi.fn(async () => ({
      resources: [
        { name: "guide", uri: "resource://docs/guide" },
      ],
    }))
    const readResource = vi.fn(async ({ uri }: { uri: string }) => ({
      contents: [{ mimeType: "text/markdown", text: "# Guide", uri }],
    }))
    const source = mcpResources({ server: { listResources, readResource } })
    const ctx = { rootDir: "/tmp" }

    await expect(source.getKeys(ctx)).resolves.toEqual(["docs/guide.md"])
    await expect(source.getMeta?.("docs/guide.md", ctx)).resolves.toMatchObject({ mimeType: "text/markdown" })
    await expect(source.getItem("docs/guide.md", ctx)).resolves.toMatchObject({ content: "# Guide", mediaType: "text/markdown" })
    await expect(source.getItems?.(ctx)).resolves.toMatchObject([{ content: "# Guide", key: "docs/guide.md" }])

    expect(listResources).toHaveBeenCalledTimes(1)
    expect(readResource).toHaveBeenCalledTimes(1)
  })

  it("deduplicates concurrent cold calls on the same SourceContext and evicts rejected listings", async () => {
    let attempt = 0
    const listResources = vi.fn(async () => {
      attempt++
      if (attempt === 1) throw new Error("transient list failure")
      await new Promise(resolve => setTimeout(resolve, 10))
      return {
        resources: [
          { mimeType: "text/plain", name: "a.txt", uri: "resource://docs/a.txt" },
          { mimeType: "text/plain", name: "b.txt", uri: "resource://docs/b.txt" },
        ],
      }
    })
    const readResource = vi.fn(async ({ uri }: { uri: string }) => ({
      contents: [{ mimeType: "text/plain", text: uri, uri }],
    }))
    const source = mcpResources({ server: { listResources, readResource } })
    const ctx = { rootDir: "/tmp" }

    await expect(source.getKeys(ctx)).rejects.toThrow("transient list failure")
    expect(listResources).toHaveBeenCalledTimes(1)

    const [keys, meta, itemA, itemB] = await Promise.all([
      source.getKeys(ctx),
      source.getMeta?.("docs/a.txt", ctx),
      source.getItem("docs/a.txt", ctx),
      source.getItem("docs/b.txt", ctx),
    ])
    expect(keys).toEqual(["docs/a.txt", "docs/b.txt"])
    expect(meta).toMatchObject({ uri: "resource://docs/a.txt" })
    expect(itemA.content).toBe("resource://docs/a.txt")
    expect(itemB.content).toBe("resource://docs/b.txt")
    expect(listResources).toHaveBeenCalledTimes(2)
    expect(readResource).toHaveBeenCalledTimes(2)
  })

  it("isolates cached listings across distinct contexts and omits caching when no context is passed", async () => {
    let version = 0
    const listResources = vi.fn(async () => {
      version++
      return {
        resources: [{ mimeType: "text/plain", name: `v${version}.txt`, uri: `resource://docs/v${version}.txt` }],
      }
    })
    const source = mcpResources({
      server: {
        listResources,
        async readResource({ uri }) {
          return { contents: [{ mimeType: "text/plain", text: uri, uri }] }
        },
      },
    })

    const ctx1 = { rootDir: "/tmp" }
    const ctx2 = { rootDir: "/tmp" }
    await expect(source.getKeys(ctx1)).resolves.toEqual(["docs/v1.txt"])
    await expect(source.getKeys(ctx2)).resolves.toEqual(["docs/v2.txt"])
    await expect(source.getKeys(ctx1)).resolves.toEqual(["docs/v1.txt"])
    await expect(source.getKeys(undefined as never)).resolves.toEqual(["docs/v3.txt"])
    await expect(source.getKeys(undefined as never)).resolves.toEqual(["docs/v4.txt"])
    expect(listResources).toHaveBeenCalledTimes(4)
  })

  it("honors abort signals on cached SourceContext hits", async () => {
    const controller = new AbortController()
    const source = mcpResources({
      server: {
        async listResources() {
          return { resources: [{ name: "guide", uri: "resource://docs/guide" }] }
        },
        async readResource({ uri }) {
          return { contents: [{ mimeType: "text/markdown", text: "# Guide", uri }] }
        },
      },
    })
    const ctx = { rootDir: "/tmp", signal: controller.signal }
    await expect(source.getKeys(ctx)).resolves.toEqual(["docs/guide.md"])

    const reason = new Error("aborted after list")
    controller.abort(reason)
    await expect(source.getMeta?.("docs/guide.md", ctx)).rejects.toBe(reason)
    await expect(source.getItem("docs/guide.md", ctx)).rejects.toBe(reason)
  })
})

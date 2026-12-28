import { parsePluginManifest, parsePluginMcp } from "@vite-hub/internal/agent-plugins"
import { describe, expect, it } from "vitest"

import { officialSchemaAccepts } from "../../internal/test/agent-plugins/oracle.ts"
import { definePlugin, pluginDigest, pluginFiles, servePlugin } from "../src/agent-plugins.ts"

const decoder = new TextDecoder()
const png = new Uint8Array([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 13])
const readJson = (files: Record<string, Uint8Array>, path: string): unknown => JSON.parse(decoder.decode(files[path]))

describe("mcp.json", () => {
  const plugin = definePlugin({ name: "release-tools", mcp: {} })

  it("changes the archive digest when the MCP origin changes", async () => {
    const first = await pluginDigest(plugin, { origin: "https://one.example.com" })
    expect(await pluginDigest(plugin, { origin: "https://two.example.com" })).not.toBe(first)
  })

  it("lists the app MCP server as one Streamable HTTP server at the origin", () => {
    const mcp = readJson(pluginFiles(plugin, { origin: "https://app.example.com" }), "mcp.json")
    expect(mcp).toEqual({
      $schema: "https://agent-plugins.org/schemas/1.1.0/mcp.schema.json",
      mcpServers: { "release-tools": { type: "streamable-http", url: "https://app.example.com/mcp" } },
    })
    expect(officialSchemaAccepts("mcp", "1.1.0", mcp)).toBe(true)
    expect(parsePluginMcp(mcp, { manifestVersion: "1.1.0" }).reports).toEqual([])
  })

  it("uses the route and accepts an HTTP origin of a loopback host", () => {
    const routed = definePlugin({ name: "release-tools", mcp: { route: "/api/mcp" } })
    expect(readJson(pluginFiles(routed, { origin: "http://localhost:3000/" }), "mcp.json")).toMatchObject({ mcpServers: { "release-tools": { url: "http://localhost:3000/api/mcp" } } })
    expect(readJson(pluginFiles(routed, { origin: "http://127.0.0.1:8787" }), "mcp.json")).toMatchObject({ mcpServers: { "release-tools": { url: "http://127.0.0.1:8787/api/mcp" } } })
  })

  it("takes the origin of the request when it serves the package", async () => {
    const response = await servePlugin(new Request("https://preview.example.com/.well-known/agent-plugin/release-tools/mcp.json"), plugin)
    expect(await response?.json()).toMatchObject({ mcpServers: { "release-tools": { url: "https://preview.example.com/mcp" } } })
  })

  it("rejects an HTTP origin of another host, a missing origin and a value that is not an origin", () => {
    expect(() => pluginFiles(plugin, { origin: "http://app.example.com" })).toThrow(expect.objectContaining({ code: "PLUGIN_MCP_URL_INSECURE" }))
    for (const origin of [undefined, "app.example.com", "https://app.example.com/docs", "ftp://app.example.com"]) {
      expect(() => pluginFiles(plugin, { origin }), String(origin)).toThrow(expect.objectContaining({ code: "PLUGIN_ORIGIN_INVALID" }))
    }
  })

  it("rejects a route that is not a path of the app", () => {
    for (const route of ["mcp", "//evil.example/mcp", "/mcp?x=1", "/mcp#x", "/m cp"]) {
      expect(() => definePlugin({ name: "a", mcp: { route } }), route).toThrow(expect.objectContaining({ code: "PLUGIN_ROUTE_INVALID" }))
    }
  })

  it("leaves out mcp.json and needs no origin without mcp", () => {
    expect(Object.keys(pluginFiles(definePlugin({ name: "a" })))).toEqual(["plugin.json"])
  })
})

describe("icon, extensions and policy URLs", () => {
  const plugin = definePlugin({
    name: "release-tools",
    displayName: "Release tools",
    privacyPolicyUrl: "https://example.com/privacy",
    termsOfServiceUrl: "https://example.com/terms",
    extensions: { "com.example.client": { setting: true } },
    icon: png,
    files: { "com.example.client/settings.json": "{}\n" },
  })

  it("writes them to a manifest that the official schema and the format core accept", () => {
    const manifest = readJson(pluginFiles(plugin), "plugin.json")
    expect(manifest).toMatchObject({ privacyPolicyUrl: "https://example.com/privacy", termsOfServiceUrl: "https://example.com/terms", extensions: { "com.example.client": { setting: true } } })
    expect(officialSchemaAccepts("plugin", "1.1.0", manifest)).toBe(true)
    expect(parsePluginManifest(manifest).reports).toEqual([])
  })

  it("writes the icon to assets/icon.png and serves it as PNG", async () => {
    expect(pluginFiles(plugin)["assets/icon.png"]).toEqual(png)
    const response = await servePlugin(new Request("https://app.example.com/.well-known/agent-plugin/release-tools/assets/icon.png"), plugin)
    expect(response?.headers.get("content-type")).toBe("image/png")
  })

  it("rejects an icon that is not PNG and extension data that is not an object", () => {
    expect(() => definePlugin({ name: "a", icon: new TextEncoder().encode("<svg/>") })).toThrow(expect.objectContaining({ code: "PLUGIN_ICON_NOT_PNG" }))
    expect(() => definePlugin({ name: "a", icon: png.subarray(0, 4) })).toThrow(expect.objectContaining({ code: "PLUGIN_ICON_NOT_PNG" }))
    // @ts-expect-error A JavaScript caller can pass a namespace that is not an object.
    expect(() => definePlugin({ name: "a", extensions: { "com.example.client": true } })).toThrow(expect.objectContaining({ code: "PLUGIN_MANIFEST_INVALID" }))
  })
})

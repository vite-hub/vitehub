import { describe, expect, it } from "vitest"

import { agentPluginsVersions, isMcpServerUrl, parsePluginJson, parsePluginManifest, parsePluginMcp } from "../src/agent-plugins/index.ts"
import { fixturePlugins, officialSchemaAccepts, readFixtureText, schemaId, specExamples } from "./agent-plugins/oracle.ts"

const sinceNext = { "1.0.0": "invalid", "1.1.0": "valid" } as const
const remote = { type: "streamable-http", url: "https://example.com/mcp" }
const stdio = { type: "stdio", command: "node" }

const servers: Array<[name: string, server: unknown, outcome: "valid" | "invalid" | "stricter" | typeof sinceNext]> = [
  ["stdio with a command", stdio, "valid"],
  ["stdio with each field", { ...stdio, command: "./bin/server", args: ["${PLUGIN_ROOT}/a", ""], env: { A: "${PLUGIN_DATA}", constructor: "c" }, cwd: "./work" }, "valid"],
  ["command path with a space", { ...stdio, command: "./bin/posix/probe token.sh" }, "valid"],
  ["cwd that is the plugin root", { ...stdio, cwd: "${PLUGIN_ROOT}" }, "valid"],
  ["cwd below the plugin root", { ...stdio, cwd: "${PLUGIN_ROOT}/a/../b" }, "valid"],
  ["cwd that is the data directory", { ...stdio, cwd: "${PLUGIN_DATA}" }, "valid"],
  ["cwd below the data directory", { ...stdio, cwd: "${PLUGIN_DATA}/cache" }, "valid"],
  ["streamable HTTP", remote, "valid"],
  ["streamable HTTP with headers", { ...remote, headers: { "X-Api-Version": "2", "accept": "a, b" } }, "valid"],
  ["legacy SSE", { type: "sse", url: "https://example.com/sse?a=1" }, "valid"],
  ["HTTP on localhost", { ...remote, url: "http://localhost:3000/mcp" }, "valid"],
  ["HTTP on an IPv4 loopback address", { ...remote, url: "http://127.0.0.2/mcp" }, "valid"],
  ["HTTP on the IPv6 loopback address", { ...remote, url: "http://[::1]:8080/mcp" }, "valid"],
  ["stdio extensions", { ...stdio, extensions: { "com.example": { a: 1 } } }, sinceNext],
  ["remote extensions", { ...remote, extensions: {} }, sinceNext],
  ["no type", { command: "node" }, "invalid"],
  ["unknown type", { type: "http", url: "https://example.com" }, "invalid"],
  ["stdio without a command", { type: "stdio" }, "invalid"],
  ["empty command", { ...stdio, command: "" }, "invalid"],
  ["stdio with an unknown field", { ...stdio, timeout: 1 }, "invalid"],
  ["stdio with a field of the remote variant", { ...stdio, url: "https://example.com" }, "invalid"],
  ["remote with a field of the stdio variant", { ...remote, command: "node" }, "invalid"],
  ["args that are not text", { ...stdio, args: [1] }, "invalid"],
  ["env value that is not text", { ...stdio, env: { A: 1 } }, "invalid"],
  ["env that sets PLUGIN_ROOT", { ...stdio, env: { PLUGIN_ROOT: "/" } }, "invalid"],
  ["env that sets PLUGIN_DATA", { ...stdio, env: { PLUGIN_DATA: "/" } }, "invalid"],
  ["cwd that is `.`", { ...stdio, cwd: "." }, "invalid"],
  ["absolute cwd", { ...stdio, cwd: "/tmp" }, "invalid"],
  ["cwd with another placeholder", { ...stdio, cwd: "${HOME}/a" }, "invalid"],
  ["cwd with text after the placeholder", { ...stdio, cwd: "${PLUGIN_ROOT}x" }, "invalid"],
  ["remote without a URL", { type: "sse" }, "invalid"],
  ["empty URL", { ...remote, url: "" }, "invalid"],
  ["header value that is not text", { ...remote, headers: { a: 1 } }, "invalid"],
  ["extension namespace that is not an object", { ...stdio, extensions: { "com.example": 1 } }, "invalid"],
  ["shell command string", { ...stdio, command: "node server.js" }, "stricter"],
  ["absolute command", { ...stdio, command: "/usr/bin/node" }, "stricter"],
  ["parent-relative command", { ...stdio, command: "../node" }, "stricter"],
  ["command with a directory and no `./`", { ...stdio, command: "bin/server" }, "stricter"],
  ["command with a placeholder", { ...stdio, command: "${PLUGIN_ROOT}/bin/server" }, "stricter"],
  ["command that leaves the plugin root", { ...stdio, command: "./../server" }, "stricter"],
  ["command that is `.`", { ...stdio, command: "." }, "stricter"],
  ["command that is `..`", { ...stdio, command: ".." }, "stricter"],
  ["command that is the plugin root", { ...stdio, command: "./." }, "stricter"],
  ["command that names a directory", { ...stdio, command: "./bin/" }, "stricter"],
  ["command with a NUL", { ...stdio, command: "node\0" }, "stricter"],
  ["plugin-relative command with a NUL", { ...stdio, command: "./bin/server\0x" }, "stricter"],
  ["cwd that leaves the plugin root", { ...stdio, cwd: "./a/../.." }, "stricter"],
  ["cwd that leaves the data directory", { ...stdio, cwd: "${PLUGIN_DATA}/.." }, "stricter"],
  ["relative URL", { ...remote, url: "/mcp" }, "stricter"],
  ["URL without a scheme", { ...remote, url: "//example.com/mcp" }, "stricter"],
  ["URL with another scheme", { ...remote, url: "ws://localhost/mcp" }, "stricter"],
  ["HTTP on another host", { ...remote, url: "http://example.com/mcp" }, "stricter"],
  ["HTTP on 0.0.0.0", { ...remote, url: "http://0.0.0.0/mcp" }, "stricter"],
  ["HTTP on a host that starts with localhost", { ...remote, url: "http://localhost.example.com/mcp" }, "stricter"],
  ["URL with user information", { ...remote, url: "https://user:secret@example.com/mcp" }, "stricter"],
  ["URL with a fragment", { ...remote, url: "https://example.com/mcp#a" }, "stricter"],
  ["URL with a placeholder", { ...remote, url: "https://example.com/${PLUGIN_ROOT}/ mcp" }, "stricter"],
  ["header name with a space", { ...remote, headers: { "X Api": "a" } }, "stricter"],
  ["empty header name", { ...remote, headers: { "": "a" } }, "stricter"],
  ["header value with a line break", { ...remote, headers: { a: "b\r\nc: d" } }, "stricter"],
  ["header value with a NUL", { ...remote, headers: { a: "b\0" } }, "stricter"],
  ["header value with a first space", { ...remote, headers: { a: " b" } }, "stricter"],
  ["header names that differ only in case", { ...remote, headers: { "X-A": "1", "x-a": "2" } }, "stricter"],
]

function parse(document: unknown, manifestVersion: (typeof agentPluginsVersions)[number] = "1.1.0") {
  return parsePluginMcp(document, { manifestVersion })
}

describe.each(agentPluginsVersions)("mcp.json of Agent Plugins %s", (version) => {
  it.each(servers)("gives the verdict of the specification for a server: %s", (_name, server, expected) => {
    const outcome = typeof expected === "string" ? expected : sinceNext[version]
    const { value, reports } = parse({ $schema: schemaId("mcp", version), mcpServers: { valid: stdio, server } }, version)

    expect(officialSchemaAccepts("mcp", version, server, "server")).toBe(outcome !== "invalid")
    expect(Object.keys(value?.servers ?? {})).toEqual(outcome === "valid" ? ["valid", "server"] : ["valid"])
    expect(reports.every(report => report.code === "mcp.server-invalid" && report.path[1] === "server")).toBe(true)
    expect(reports.length > 0).toBe(outcome !== "valid")
  })

  it.each([
    ["no servers", { mcpServers: {} }, true],
    ["no `mcpServers`", {}, false],
    ["`mcpServers` as an array", { mcpServers: [] }, false],
    ["an unknown top-level field", { mcpServers: {}, inputs: [] }, false],
  ])("gives the same verdict as the official schema for a document with %s", (_name, fields, valid) => {
    const document = { $schema: schemaId("mcp", version), ...fields }

    expect(officialSchemaAccepts("mcp", version, document)).toBe(valid)
    expect(parse(document, version)).toEqual(valid ? { value: { specVersion: version, servers: {} }, reports: [] } : { value: undefined, reports: [expect.objectContaining({ code: "mcp.invalid" })] })
  })
})

describe("mcp.json failure boundaries", () => {
  it.each([
    ["an array", [], "mcp.invalid"],
    ["no `$schema`", { mcpServers: {} }, "mcp.invalid"],
    ["a version that the client does not support", { $schema: "https://agent-plugins.org/schemas/2.0.0/mcp.schema.json", mcpServers: {} }, "mcp.version-unsupported"],
    ["another version than plugin.json", { $schema: schemaId("mcp", "1.0.0"), mcpServers: {} }, "mcp.version-mismatch"],
  ])("disables the component for %s", (_name, document, code) => {
    expect(parse(document)).toEqual({ value: undefined, reports: [expect.objectContaining({ code })] })
  })

  it("keeps a server with the name of an Object.prototype member", () => {
    const document = JSON.parse(`{ "$schema": "${schemaId("mcp", "1.1.0")}", "mcpServers": { "__proto__": { "type": "stdio", "command": "node" } } }`)
    expect(Object.hasOwn(parse(document).value!.servers, "__proto__")).toBe(true)
  })

  it.each(["https://example.com", "HTTPS://EXAMPLE.COM/a?b=@c", "http://127.1.2.3:1/"])("accepts the URL %s", (url) => {
    expect(isMcpServerUrl(url)).toBe(true)
  })

  it.each(["http:localhost", "https:\\\\example.com", " https://example.com", "http://[::2]/", "http://127.0.0.1.example.com/", "https://@example.com"])("rejects the URL %s", (url) => {
    expect(isMcpServerUrl(url)).toBe(false)
  })
})

describe("mcp.json documents from upstream", () => {
  const examples = specExamples.filter(example => String(Object(example.value).$schema).endsWith("mcp.schema.json"))

  it("gives each MCP example of the specification its verdict", () => {
    expect(examples.map(example => example.heading)).toEqual(["4.1 General requirements", "4.1 General requirements", "Transport support", "9.2 Placeholder expansion"])
    for (const [index, { value }] of examples.entries()) {
      const valid = index !== 1
      expect(officialSchemaAccepts("mcp", "1.1.0", value)).toBe(valid)
      expect(Object.keys(parse(value).value!.servers)).toEqual(valid ? Object.keys(Object(value).mcpServers) : [])
      expect(parse(value).reports.map(report => report.path.at(-1))).toEqual(valid ? [] : ["command", "cwd"])
    }
  })

  function loadFixture(plugin: string) {
    const manifest = parsePluginManifest(parsePluginJson("plugin", readFixtureText(`${plugin}/plugin.json`)).value)
    const json = parsePluginJson("mcp", readFixtureText(`${plugin}/mcp.json`))
    return json.value === undefined ? json : parse(json.value, manifest.value!.specVersion)
  }

  it("loads each server of the core fixture", () => {
    const { value, reports } = loadFixture(fixturePlugins.find(plugin => plugin.endsWith("-core"))!)

    expect(reports).toEqual([])
    expect(Object.keys(Object(value).servers).length).toBeGreaterThan(0)
    expect(Object.keys(Object(value).servers)).toEqual(Object.keys(JSON.parse(readFixtureText("conformance/plugins/agent-plugins-conformance-core/mcp.json")).mcpServers))
  })

  it("disables MCP for the fixture whose mcp.json is not JSON", () => {
    expect(loadFixture(fixturePlugins.find(plugin => plugin.endsWith("-invalid-mcp"))!)).toEqual({ value: undefined, reports: [expect.objectContaining({ code: "mcp.json-invalid" })] })
  })

  it("skips each invalid server of the recovery fixture and keeps the valid one", () => {
    const { value, reports } = loadFixture(fixturePlugins.find(plugin => plugin.endsWith("-recovery"))!)
    const linked = ["recovery-command-symlink-posix", "recovery-command-symlink-windows", "recovery-cwd-symlink-escape"]

    expect(Object.keys(Object(value).servers)).toEqual(["recovery-valid", ...linked])
    expect(new Set(reports.map(report => report.path[1])).size).toBe(23)
  })
})

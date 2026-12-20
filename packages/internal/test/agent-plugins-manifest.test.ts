import { describe, expect, it } from "vitest"

import { agentPluginsVersions, isPluginName, parsePluginJson, parsePluginManifest } from "../src/agent-plugins/index.ts"
import { fixturePlugins, officialSchemaAccepts, readFixtureText, schemaId, specExamples } from "./agent-plugins/oracle.ts"

const sinceNext = { "1.0.0": "fatal-unknown", "1.1.0": "valid" } as const

const corpus: Array<[name: string, fields: Record<string, unknown>, outcome: "valid" | "invalid" | "unknown-field" | typeof sinceNext]> = [
  ["name only", { name: "minimal-plugin" }, "valid"],
  ["all 1.0.0 fields", { name: "a.b-c9", version: "1.0.0", description: "", author: { name: "A", email: "a@example.com", url: "https://example.com" }, homepage: "h", repository: "r", license: "MIT", keywords: ["a", "a"], extensions: { "com.example": { any: [1] } } }, "valid"],
  ["empty author and keywords", { name: "a", author: {}, keywords: [], extensions: {} }, "valid"],
  ["name of 64 characters", { name: "a".repeat(64) }, "valid"],
  ["displayName", { name: "a", displayName: "A" }, sinceNext],
  ["policy links", { name: "a", privacyPolicyUrl: "p", termsOfServiceUrl: "t" }, sinceNext],
  ["no name", {}, "invalid"],
  ["name of 65 characters", { name: "a".repeat(65) }, "invalid"],
  ["empty name", { name: "" }, "invalid"],
  ["uppercase name", { name: "Plugin" }, "invalid"],
  ["name with a first hyphen", { name: "-a" }, "invalid"],
  ["name with a last dot", { name: "a." }, "invalid"],
  ["name with two hyphens", { name: "a--b" }, "invalid"],
  ["name with two dots", { name: "a..b" }, "invalid"],
  ["name with an underscore", { name: "a_b" }, "invalid"],
  ["numeric version", { name: "a", version: 1 }, "invalid"],
  ["null description", { name: "a", description: null }, "invalid"],
  ["author as text", { name: "a", author: "A" }, "invalid"],
  ["author with an unknown field", { name: "a", author: { handle: "a" } }, "invalid"],
  ["keywords as text", { name: "a", keywords: "a" }, "invalid"],
  ["keyword that is not text", { name: "a", keywords: [1] }, "invalid"],
  ["extension namespace that is not an object", { name: "a", extensions: { "com.example": true } }, "invalid"],
  ["unknown field", { name: "a", skills: "./skills" }, "unknown-field"],
]

describe.each(agentPluginsVersions)("plugin.json of Agent Plugins %s", (version) => {
  it.each(corpus)("gives the same verdict as the official schema: %s", (_name, fields, expected) => {
    const outcome = typeof expected === "string" ? expected : sinceNext[version]
    const document = { $schema: schemaId("plugin", version), ...fields }
    const { value, reports } = parsePluginManifest(document)

    expect(officialSchemaAccepts("plugin", version, document)).toBe(outcome === "valid")
    expect(value !== undefined).toBe(outcome !== "invalid")
    expect(reports.map(report => report.code)).toEqual(outcome === "valid" ? [] : expect.arrayContaining([outcome === "invalid" ? "manifest.invalid" : "manifest.unknown-field"]))
  })

  it("returns the manifest without `$schema` and without unknown fields", () => {
    expect(parsePluginManifest({ $schema: schemaId("plugin", version), name: "a", keywords: ["k"], components: [] })).toEqual({
      value: { specVersion: version, manifest: { name: "a", keywords: ["k"] } },
      reports: [{ code: "manifest.unknown-field", message: expect.any(String), path: ["components"] }],
    })
  })
})

describe("plugin.json failure boundaries", () => {
  it.each([
    ["an array", [], "manifest.invalid"],
    ["no `$schema`", { name: "a" }, "manifest.invalid"],
    ["a `$schema` that is not text", { $schema: 1, name: "a" }, "manifest.invalid"],
    ["a version that the client does not support", { $schema: "https://agent-plugins.org/schemas/2.0.0/plugin.schema.json", name: "a" }, "manifest.version-unsupported"],
    ["the schema identifier of another document", { $schema: schemaId("mcp", "1.1.0"), name: "a" }, "manifest.version-unsupported"],
  ])("rejects %s", (_name, document, code) => {
    expect(parsePluginManifest(document)).toEqual({ value: undefined, reports: [expect.objectContaining({ code })] })
  })

  it("rejects text that is not JSON", () => {
    expect(parsePluginJson("plugin", "{ \"name\": ")).toEqual({ value: undefined, reports: [expect.objectContaining({ code: "manifest.json-invalid" })] })
  })

  it("ignores `extensions` that is not an object in 1.0.0 and rejects the plugin in 1.1.0", () => {
    expect(parsePluginManifest({ $schema: schemaId("plugin", "1.0.0"), name: "a", extensions: false })).toEqual({
      value: { specVersion: "1.0.0", manifest: { name: "a" } },
      reports: [expect.objectContaining({ code: "manifest.extensions-ignored", path: ["extensions"] })],
    })
    expect(parsePluginManifest({ $schema: schemaId("plugin", "1.1.0"), name: "a", extensions: false }).value).toBeUndefined()
  })

  it("keeps an extension namespace with the name of an Object.prototype member", () => {
    const document = JSON.parse(`{ "$schema": "${schemaId("plugin", "1.1.0")}", "name": "a", "extensions": { "constructor": { "a": 1 } } }`)
    expect(parsePluginManifest(document).value?.manifest.extensions).toEqual({ constructor: { a: 1 } })
  })

  it.each(["a", "a1", "my-plugin", "com.example.plugin", "0"])("accepts the name %s", (name) => {
    expect(isPluginName(name)).toBe(true)
  })
})

describe("plugin.json documents from upstream", () => {
  const examples = specExamples.filter(example => String(Object(example.value).$schema).endsWith("plugin.schema.json"))

  it("accepts each manifest example of the specification", () => {
    expect(examples.map(example => example.heading)).toEqual(["5.2 Manifest object", "5.2 Manifest object", "8.1 Extension data"])
    for (const { value } of examples) {
      expect(officialSchemaAccepts("plugin", "1.1.0", value)).toBe(true)
      expect(parsePluginManifest(value)).toEqual({ value: expect.objectContaining({ specVersion: "1.1.0" }), reports: [] })
    }
  })

  it.each(fixturePlugins)("loads the manifest of %s", (plugin) => {
    const json = parsePluginJson("plugin", readFixtureText(`${plugin}/plugin.json`))
    const { value, reports } = parsePluginManifest(json.value)

    expect(value?.manifest.name).toBe(plugin.split("/").at(-1) === "example" ? "agent-plugins-example" : plugin.split("/").at(-1))
    expect(reports.map(report => report.code)).toEqual(plugin.endsWith("-recovery") ? ["manifest.unknown-field", "manifest.extensions-ignored"] : [])
    expect(officialSchemaAccepts("plugin", value!.specVersion, json.value)).toBe(!plugin.endsWith("-recovery"))
  })
})

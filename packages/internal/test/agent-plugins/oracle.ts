import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

import { Validator } from "@cfworker/json-schema"

import type { AgentPluginsVersion, PluginDocumentKind } from "../../src/agent-plugins/index.ts"

export const fixturesRoot = join(import.meta.dirname, "../../../../test/fixtures/agent-plugins")

const specification = readFileSync(join(fixturesRoot, "spec/1.1.0.md"), "utf8")

export const specExamples = [...specification.matchAll(/^(#{2,5}) (.+?)(?: \[#.*\])?$|^```json\n([\s\S]*?)\n```$/gm)].reduce<{ heading: string, value: unknown }[]>((examples, [, level, heading, json]) => {
  if (level) return [...examples, { heading: heading!, value: undefined }]
  return [...examples, { heading: examples.findLast(example => example.value === undefined)!.heading, value: JSON.parse(json!) }]
}, []).filter(example => example.value !== undefined)

export function readFixtureText(path: string): string {
  return readFileSync(join(fixturesRoot, path), "utf8")
}

export function schemaId(kind: PluginDocumentKind, version: AgentPluginsVersion): string {
  return `https://agent-plugins.org/schemas/${version}/${kind}.schema.json`
}

export const fixturePlugins = [
  ...readdirSync(join(fixturesRoot, "conformance/plugins")).map(name => `conformance/plugins/${name}`),
  "example",
]

function officialSchema(kind: PluginDocumentKind, version: AgentPluginsVersion): Record<string, unknown> {
  return JSON.parse(readFixtureText(`schemas/${version}/${kind}.schema.json`))
}

export function officialSchemaAccepts(kind: PluginDocumentKind, version: AgentPluginsVersion, value: unknown, definition?: string): boolean {
  const schema = officialSchema(kind, version)
  const validator = new Validator(definition ? { $ref: `${String(schema.$id)}#/$defs/${definition}` } : schema, "2020-12")
  if (definition) validator.addSchema(schema)
  return validator.validate(value).valid
}

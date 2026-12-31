import { isRuntimeRecord } from "./runtime-type.ts"
import { agentOutputJsonSchema } from "./agent-structured-output.ts"

import type { AgentOutputDefinition } from "../types.ts"

const nameMaps = new Set(["$defs", "definitions", "patternProperties", "properties"])
const keywords = new Set([
  ...nameMaps, "$ref", "additionalProperties", "allOf", "anyOf", "const", "description", "enum", "exclusiveMaximum", "exclusiveMinimum",
  "items", "maxItems", "maxLength", "maximum", "minItems", "minLength", "minimum", "required", "title", "type",
])

function compatible(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(compatible)
  if (!isRuntimeRecord(schema)) return schema
  return Object.fromEntries(Object.entries(schema).flatMap(([key, value]) => {
    if (key === "oneOf") return [["anyOf", compatible(value)]]
    if (!keywords.has(key)) return []
    if (key === "items" && Array.isArray(value)) return []
    if (key === "const" || key === "enum") return [[key, value]]
    if (nameMaps.has(key) && isRuntimeRecord(value)) return [[key, Object.fromEntries(Object.entries(value).map(([name, item]) => [name, compatible(item)]))]]
    return [[key, compatible(value)]]
  }))
}

const movedReference = /"\$ref":"#\/(?!(?:\$defs|definitions)\/[^/"]+")/
const propertyName = /^[\w.-]{1,64}$/

function staysInInstructions(schema: Record<string, unknown>): boolean {
  return ["allOf", "anyOf", "oneOf"].some(key => key in schema)
    || movedReference.test(JSON.stringify(schema))
    || (isRuntimeRecord(schema.properties) && Object.keys(schema.properties).some(name => !propertyName.test(name)))
}

/**
 * The Claude Code argument that makes the model answer with the output schema. Claude Code accepts
 * object schemas only and does not start with a keyword or format it does not know, so those are
 * removed, and so are tuple `items`, which Anthropic refuses. Without them a value can match two `oneOf` branches, so `oneOf` becomes `anyOf`. ViteHub validates the answer against the full schema afterwards.
 * Anthropic refuses the whole run when the root is a union or a field name is not a plain identifier, so those schemas stay in the instructions only.
 * So do schemas with a `$ref` to a place other than a definition, because the changes above can move that place.
 */
export function claudeOutputSchemaArg(output: AgentOutputDefinition | undefined): string | undefined {
  const schema = output && agentOutputJsonSchema(output.schema)
  return schema?.type === "object" && !staysInInstructions(schema) ? `--json-schema ${JSON.stringify(JSON.stringify(compatible(schema)))}` : undefined
}

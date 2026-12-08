import { isPlainRecord } from "@vite-hub/internal/object"
import { defineOperation } from "@vite-hub/internal/operations"
import * as v from "valibot"

import { attempt, contentRuntime, guard, text } from "./operation-helpers.ts"
import { contentReferenceFields } from "./reference.ts"

import type { ContentDevSchemaField, ContentDevSchemaResult } from "./results.ts"

function typeOf(schema: unknown): string {
  if (!isPlainRecord(schema)) return "any"
  const { items, type } = schema
  const names = (Array.isArray(type) ? type : [type]).filter((name): name is string => typeof name === "string")
  if (!names.length) return "any"
  return names.map(name => name === "array" && isPlainRecord(items) ? `${typeOf(items)}[]` : name).join(" | ")
}

function fieldsOf(schema: Record<string, unknown>): ContentDevSchemaField[] {
  const properties = isPlainRecord(schema.properties) ? schema.properties : {}
  const required = Array.isArray(schema.required) ? schema.required : []
  const references = new Map(contentReferenceFields(schema).map(({ field, collection }) => [field, collection]))
  return Object.entries(properties).map(([name, property]) => {
    const field: ContentDevSchemaField = { name, required: required.includes(name), type: typeOf(property) }
    if (isPlainRecord(property) && property.default !== undefined) field.default = property.default
    if (isPlainRecord(property) && typeof property.description === "string") field.description = property.description
    const target = references.get(name)
    if (target !== undefined) field.references = target
    return field
  })
}

export const schemaOperation = defineOperation({
  cli: { command: "schema", positional: ["collection"] },
  description: "Show the schema of one collection: its fields with type, required, default, and description, its paths and format, and the JSON Schema of its frontmatter.",
  input: v.strictObject({ collection: text }),
  kind: "read",
  name: "content.schema",
  run: async (input, context): Promise<ContentDevSchemaResult> => attempt(async () => {
    const content = await contentRuntime()
    const access = guard(content, context)
    const collection = content.collection(input.collection)
    await access.allow("read-draft", collection.name)
    const result: ContentDevSchemaResult = {
      fields: fieldsOf(collection.schema),
      format: collection.format,
      kind: collection.kind,
      label: collection.label,
      name: collection.name,
      path: collection.path,
      paths: [...collection.paths],
      schema: collection.schema,
    }
    if (collection.titleField) result.titleField = collection.titleField
    if (collection.urlPattern) result.url = collection.urlPattern
    if (collection.locales) result.locales = [...collection.locales]
    return result
  }),
  section: "content",
})

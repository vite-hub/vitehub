import { standardJsonSchema, standardJsonSchemaDateOptions } from "@vite-hub/internal/standard-schema"

import type { ContentField, ContentFields } from "./documents.ts"

/**
 * JSON Schema for the frontmatter, for forms and tools. A Zod `Date` field, such as `z.coerce.date()`, becomes a
 * `date-time` string. Fields without a Standard JSON Schema, such as plain Valibot schemas, become `{}`.
 */
export function fieldsJsonSchema(fields: ContentFields): Record<string, unknown> {
  const properties: Record<string, unknown> = {}
  const required: string[] = []
  for (const [name, field] of Object.entries(fields)) {
    const schema = standardJsonSchema(field, "input", "draft-2020-12", standardJsonSchemaDateOptions) ?? {}
    delete schema.$schema
    properties[name] = schema
    if (!acceptsUndefined(field)) required.push(name)
  }
  return required.length ? { type: "object", properties, required } : { type: "object", properties }
}

function acceptsUndefined(field: ContentField): boolean {
  try {
    const result = field["~standard"].validate(undefined)
    return !(result instanceof Promise) && !result.issues
  }
  catch {
    return false
  }
}

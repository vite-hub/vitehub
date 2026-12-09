import type { StandardJSONSchemaV1, StandardSchemaV1 } from "@standard-schema/spec"

/** A `markdown()` field: a Standard Schema and Standard JSON Schema for Markdown text. */
export type ContentMarkdownField = StandardSchemaV1<string, string> & StandardJSONSchemaV1<string, string>

function jsonSchema(): Record<string, unknown> {
  return {
    type: "string",
    contentMediaType: "text/markdown",
    description: "Markdown text, such as **bold**, [links](/about), and lists.",
    "x-vitehub-markdown": true,
  }
}

/**
 * A field for rich text, stored as Markdown in a string. Its JSON Schema carries `x-vitehub-markdown`, so the Console
 * edits it with the body editor in a full-width row. It works in `.json` and `.yaml` documents, which have no body.
 * Render the value with `renderContentHtml(data.intro)`. Wrap it in `optional()` when the field can be empty.
 *
 * @example
 * fields: { title: z.string(), intro: markdown() }
 */
export function markdown(): ContentMarkdownField {
  return {
    "~standard": {
      version: 1,
      vendor: "vitehub",
      validate: value => typeof value === "string" ? { value } : { issues: [{ message: "Expected Markdown text." }] },
      jsonSchema: { input: jsonSchema, output: jsonSchema },
    },
  }
}

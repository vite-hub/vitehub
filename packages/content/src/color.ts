import type { StandardJSONSchemaV1, StandardSchemaV1 } from "@standard-schema/spec"

/** A `color()` field: a Standard Schema and Standard JSON Schema for a `#rrggbb` hex color string. */
export type ContentColorField = StandardSchemaV1<string, string> & StandardJSONSchemaV1<string, string>

const hexColor = /^#[0-9a-f]{6}$/i

function jsonSchema(): Record<string, unknown> {
  return {
    type: "string",
    pattern: "^#[0-9a-fA-F]{6}$",
    description: "A hex color, such as #1e90ff.",
    "x-vitehub-color": true,
  }
}

/**
 * A field for a color, stored as a `#rrggbb` hex string such as `#1e90ff`. Its JSON Schema carries `x-vitehub-color`,
 * so the Console shows a swatch that opens the color picker next to a hex text input. Wrap it in `optional()` when the
 * field can be empty.
 *
 * @example
 * fields: { title: z.string(), accent: color() }
 */
export function color(): ContentColorField {
  return {
    "~standard": {
      version: 1,
      vendor: "vitehub",
      validate: value => String(value) === value && hexColor.test(value)
        ? { value }
        : { issues: [{ message: "Expected a hex color, such as #1e90ff." }] },
      jsonSchema: { input: jsonSchema, output: jsonSchema },
    },
  }
}

import { payloadText } from "../../../internal/src/payload-text.ts";

export interface SchemaField {
  name: string;
  required: boolean;
  type: string;
  description: string;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined;
}

export function readSchema(schema: unknown): { text: string; fields: SchemaField[] } {
  const text = typeof schema === "string" ? JSON.stringify(schema) : payloadText(schema);
  let normalized: unknown;
  try {
    normalized = JSON.parse(text);
  }
  catch {
    normalized = undefined;
  }
  const object = record(normalized);
  const properties = record(object?.properties);
  const required = Array.isArray(object?.required) ? object.required : [];
  const fields = Object.entries(properties ?? {}).map(([name, value]) => {
    const field = record(value) ?? {};
    return {
      name,
      required: required.includes(name),
      type: Array.isArray(field.type) ? field.type.join(" | ") : String(field.type || (field.$ref ? "Reference" : "See schema")),
      description: typeof field.description === "string" ? field.description : "—",
    };
  });
  return { text, fields };
}

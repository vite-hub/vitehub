import { payloadText } from "../../../internal/src/payload-text.ts";

export interface SchemaField {
  name: string;
  required: boolean;
  type: string;
  description: string;
}

export interface ParsedSchema {
  readonly text: string;
  readonly fields: SchemaField[];
}

const schemaCache = new WeakMap<object, ParsedSchema>();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readFields(schema: unknown): SchemaField[] {
  if (!isRecord(schema)) return [];
  try {
    let source: unknown = schema;
    const toJson = Reflect.get(schema, "toJSON");
    if (typeof toJson === "function") source = Reflect.apply(toJson, schema, []);
    if (!isRecord(source)) return [];
    const properties = Reflect.get(source, "properties");
    if (!isRecord(properties)) return [];
    const rawRequired = Reflect.get(source, "required");
    const required = Array.isArray(rawRequired) && rawRequired.length > 0 ? new Set<unknown>(rawRequired) : undefined;
    const fields: SchemaField[] = [];
    for (const name of Object.keys(properties)) {
      const value = Reflect.get(properties, name);
      const field = isRecord(value) ? value : undefined;
      const rawType = field ? Reflect.get(field, "type") : undefined;
      const ref = field ? Reflect.get(field, "$ref") : undefined;
      const description = field ? Reflect.get(field, "description") : undefined;
      fields.push({
        name,
        required: required ? required.has(name) : false,
        type: Array.isArray(rawType) ? rawType.join(" | ") : String(rawType || (ref ? "Reference" : "See schema")),
        description: typeof description === "string" ? description : "—",
      });
    }
    return fields;
  }
  catch {
    return [];
  }
}

export function readSchema(schema: unknown): ParsedSchema {
  if (typeof schema === "object" && schema !== null) {
    const cached = schemaCache.get(schema);
    if (cached) return cached;
  }
  const fields = readFields(schema);
  let formatted: string | undefined;
  const parsed: ParsedSchema = {
    fields,
    get text() {
      return (formatted ??= typeof schema === "string" ? JSON.stringify(schema) : payloadText(schema));
    },
  };
  if (typeof schema === "object" && schema !== null) schemaCache.set(schema, parsed);
  return parsed;
}

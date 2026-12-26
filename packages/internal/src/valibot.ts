import { toJsonSchema } from "@valibot/to-json-schema"
import * as v from "valibot"

import { internalErrorDiagnostics } from "./error-diagnostics.ts"
import { isPlainRecord } from "./object.ts"

import type { StandardJSONSchemaV1, StandardSchemaV1 } from "@standard-schema/spec"

const jsonObject = v.custom<Record<string, unknown>>(isPlainRecord)

function jsonEntries(input: Record<string, unknown>) {
  return Object.entries(input).filter(([key]) => key !== "__proto__")
}

/** Validate values in a JSON dictionary without dropping keys such as `constructor` or `prototype`. */
export function jsonRecord<TSchema extends v.GenericSchema>(value: TSchema): v.GenericSchema<unknown, Record<string, v.InferOutput<TSchema>>> {
  return v.pipe(
    jsonObject,
    v.transform(jsonEntries),
    v.array(v.tuple([v.string(), value])),
    v.transform(entries => Object.fromEntries(entries)),
  )
}

/** Validate known JSON object fields and retain the other own fields. */
export function openJsonObject<const TEntries extends v.ObjectEntries>(entries: TEntries): v.GenericSchema<unknown, v.InferOutput<v.ObjectSchema<TEntries, undefined>> & Record<string, unknown>> {
  return v.pipe(
    jsonObject,
    v.transform(input => ({ input, fields: input })),
    v.object({ input: jsonObject, fields: v.object(entries) }),
    v.transform(({ input, fields }) => ({ ...Object.fromEntries(jsonEntries(input)), ...fields })),
  )
}

/** The JSON Schema dialects that Valibot converts to. */
export type ValibotJsonSchemaTarget = "draft-07" | "draft-2020-12" | "openapi-3.0"

interface ValibotJsonSchemaBuckets {
  input: Map<string, Record<string, unknown>>
  output: Map<string, Record<string, unknown>>
}

const valibotTargets: ReadonlySet<string> = new Set<ValibotJsonSchemaTarget>(["draft-07", "draft-2020-12", "openapi-3.0"])
const valibotJsonSchemaCache = new WeakMap<object, ValibotJsonSchemaBuckets>()

function isValibotTarget(value: unknown): value is ValibotJsonSchemaTarget {
  return valibotTargets.has(String(value))
}

function getSchemaBuckets(schema: object): ValibotJsonSchemaBuckets {
  let buckets = valibotJsonSchemaCache.get(schema)
  if (!buckets) {
    buckets = { input: new Map(), output: new Map() }
    valibotJsonSchemaCache.set(schema, buckets)
  }
  return buckets
}

function isValibotSyncSchema(schema: unknown): schema is Parameters<typeof toJsonSchema>[0] {
  return typeof schema === "object" && schema !== null && Reflect.get(schema, "kind") === "schema" && Reflect.get(schema, "async") !== true
}

/**
 * Add Standard JSON Schema conversion to a plain Valibot schema. Valibot schemas validate as Standard Schema but carry
 * no JSON Schema, so forms, tools, and model providers would get no shape for them. Other schemas, Valibot schemas that
 * already convert, and async Valibot schemas return unchanged. The copy keeps every Valibot property, so validation
 * does not change.
 *
 * `target` fixes the JSON Schema dialect. Without it, each conversion uses the dialect that the caller asks for.
 */
export function withValibotJsonSchema<TSchema extends StandardSchemaV1>(schema: TSchema, options: { target?: ValibotJsonSchemaTarget } = {}): TSchema {
  const standard = schema["~standard"]
  if (standard.vendor !== "valibot" || !isValibotSyncSchema(schema)) return schema
  // SAFETY: JSON Schema conversion is optional on Standard Schema; its presence is checked before it is read.
  if (Object.hasOwn(standard, "jsonSchema") && (standard as Partial<StandardJSONSchemaV1["~standard"]>).jsonSchema) return schema
  const buckets = getSchemaBuckets(schema)
  const fixedTarget = options.target
  const convert = (typeMode: "input" | "output", cache: Map<string, Record<string, unknown>>) => (request: StandardJSONSchemaV1.Options): Record<string, unknown> => {
    const target = fixedTarget ?? request.target
    const cached = cache.get(target)
    if (cached) return cached
    if (!isValibotTarget(target)) throw internalErrorDiagnostics.INTERNAL_VALIBOT_JSON_SCHEMA_TARGET_UNSUPPORTED({ target: String(target) })
    // SAFETY: Valibot's `JsonSchema` object is a plain JSON Schema record without an index signature.
    const converted = toJsonSchema(schema, { target, typeMode, errorMode: "ignore" }) as Record<string, unknown>
    cache.set(target, converted)
    return converted
  }
  // SAFETY: The copy keeps Valibot validation and adds only Standard JSON Schema conversion.
  return { ...schema, "~standard": { ...standard, jsonSchema: { input: convert("input", buckets.input), output: convert("output", buckets.output) } } } as TSchema
}

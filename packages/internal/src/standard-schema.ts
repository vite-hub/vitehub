import { isRecordOrFunction as isRecord } from "./object.ts"

import type { StandardJSONSchemaV1, StandardSchemaV1 } from "@standard-schema/spec"

export type StandardJsonSchemaTarget = StandardJSONSchemaV1.Target
export type StandardJsonSchemaDirection = "input" | "output"

function readOwn(value: unknown, key: string): unknown {
  if (value === null || Object(value) !== value) return
  try {
    return Reflect.get(Object(value), key)
  }
  catch {
    return undefined
  }
}

/** Whether a value carries a Standard Schema `~standard.validate` function. */
export function isStandardSchema(value: unknown): value is StandardSchemaV1 {
  const standard = readOwn(value, "~standard")
  return isRecord(standard) && typeof readOwn(standard, "validate") === "function"
}

/**
 * The issues of a Standard Schema result, or `undefined` when the result has none. The result can be an array that
 * carries its own `issues`, such as ArkType's `ArkErrors`.
 */
export function standardResultIssues(result: unknown): readonly unknown[] | undefined {
  const issues = readOwn(result, "issues")
  return Array.isArray(issues) && issues.length > 0 ? issues : undefined
}

/**
 * Read a Standard JSON Schema projection without throwing.
 *
 * Returns `undefined` when the schema has no `~standard.jsonSchema`, when the library cannot represent the type
 * (Zod throws for `Date`), or when the projection is not an object. Callers decide how to fall back.
 */
export function standardJsonSchema(
  schema: unknown,
  direction: StandardJsonSchemaDirection,
  target: StandardJsonSchemaTarget = "draft-2020-12",
  libraryOptions?: Record<string, unknown>,
): Record<string, unknown> | undefined {
  const jsonSchema = readOwn(readOwn(schema, "~standard"), "jsonSchema")
  const project = readOwn(jsonSchema, direction)
  if (typeof project !== "function") return
  try {
    const result: unknown = project.call(jsonSchema, libraryOptions ? { target, libraryOptions } : { target })
    return isRecord(result) ? result : undefined
  }
  catch {
    return undefined
  }
}

/** Run a Standard Schema validator and await its result. */
export async function validateStandardSchema<TSchema extends StandardSchemaV1>(
  schema: TSchema,
  value: unknown,
): Promise<StandardSchemaV1.Result<StandardSchemaV1.InferOutput<TSchema>>> {
  return await schema["~standard"].validate(value)
}

/** Readable dot path for a Standard Schema issue path, such as `tags.0` or `author.name`. */
export function standardIssuePath(issue: StandardSchemaV1.Issue): Array<string | number> {
  return (issue.path ?? []).map((segment) => {
    const key = isRecord(segment) && "key" in segment ? segment.key : segment
    return typeof key === "number" ? key : String(key)
  })
}

/** One line for a Standard Schema issue, such as `author.name: Required`. */
export function standardIssueText(issue: StandardSchemaV1.Issue): string {
  const path = standardIssuePath(issue).join(".")
  return path ? `${path}: ${issue.message}` : issue.message
}

/**
 * Library options that project dates as ISO strings instead of failing. Zod 4 reads them: a `Date` field, such as
 * `z.coerce.date()`, becomes `{ type: "string", format: "date-time" }`, and other types that JSON Schema cannot
 * represent become `{}`. Other libraries ignore them.
 */
export const standardJsonSchemaDateOptions: {
  unrepresentable: "any"
  override: (context: { jsonSchema: Record<string, unknown>, zodSchema?: unknown }) => void
} = {
  unrepresentable: "any",
  override(context: { jsonSchema: Record<string, unknown>, zodSchema?: unknown }) {
    const definition = readOwn(readOwn(context.zodSchema, "_zod"), "def")
    if (readOwn(definition, "type") !== "date") return
    context.jsonSchema.type = "string"
    context.jsonSchema.format = "date-time"
  },
}

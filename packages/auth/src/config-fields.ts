/*
 * Reads literal Auth configuration objects and the field attributes that shape Database columns.
 * Computed defaults stay in Better Auth, which applies them when it writes a row.
 */
import { objectProperties, staticString, staticValue, unwrapExpression } from "@vite-hub/internal/build/scan-module"

import { authDatabaseAdditionalFieldsError, authDatabaseSchemaError } from "./database-options.ts"
import { authCoreModels } from "./extension.ts"

import type { Expression, ObjectExpression } from "@vite-hub/internal/build/scan-module"

import type { AuthSchemaOptions, AuthTableField } from "./table-specs.ts"

const authFieldTypes: ReadonlySet<string> = new Set(["boolean", "date", "json", "number", "number[]", "string", "string[]"])

function readStaticBooleanOption(field: ObjectExpression, key: string, label: string, fail: (detail: string) => Error): boolean | undefined {
  if (!hasObjectProperty(field, key)) return
  const value = readStaticBooleanLiteral(readObjectPropertyValue(field, key))
  if (value === undefined) throw fail(`${label}.${key} must be \`true\` or \`false\``)
  return value
}

/** One additional field, read from its object literal: the parts that shape the column. */
export function readAdditionalField(value: Expression | undefined, key: string, label: string, pluginError?: (detail: string) => Error): AuthTableField {
  const fail = pluginError ?? authDatabaseAdditionalFieldsError
  const field = objectLiteral(value && unwrapExpression(value))
  if (!field) throw fail(`${label} must be an inline object, such as \`{ type: "string", required: false }\``)
  const typeValue = readObjectPropertyValue(field, "type")
  const unwrappedType = typeValue && unwrapExpression(typeValue)
  const type = unwrappedType?.type === "ArrayExpression" ? "string" : staticString(unwrappedType)
  if (!type || !authFieldTypes.has(type)) throw fail(`${label}.type must be one of ${[...authFieldTypes].map(name => `"${name}"`).join(", ")}, or a list of strings`)
  const fieldName = readObjectPropertyValue(field, "fieldName")
  if (fieldName && staticString(fieldName) !== key) throw (pluginError ?? authDatabaseSchemaError)(`${label}.fieldName cannot rename the column`)
  // SAFETY: The field type passed the allowlist above.
  const spec: AuthTableField = { type: type as AuthTableField["type"] }
  if (readStaticBooleanOption(field, "required", label, fail) ?? Boolean(pluginError)) spec.required = true
  if (readStaticBooleanOption(field, "unique", label, fail)) spec.unique = true
  if (readStaticBooleanOption(field, "index", label, fail)) spec.index = true
  if (readStaticBooleanOption(field, "bigint", label, fail)) spec.bigint = true
  const defaultValue = readObjectPropertyValue(field, "defaultValue")
  const staticDefault = defaultValue && staticValue(defaultValue)
  if (typeof staticDefault === "string" || typeof staticDefault === "number" || typeof staticDefault === "boolean") spec.defaultValue = staticDefault
  else if (Array.isArray(staticDefault)) {
    if (type === "string[]" && staticDefault.every(item => typeof item === "string")) spec.defaultValue = staticDefault
    if (type === "number[]" && staticDefault.every(item => typeof item === "number")) spec.defaultValue = staticDefault
  }
  const references = readObjectPropertyValue(field, "references")
  if (references) {
    const reference = staticValue(references)
    const model = typeof reference === "object" && reference !== null && !Array.isArray(reference) ? reference.model : undefined
    const target = typeof reference === "object" && reference !== null && !Array.isArray(reference) ? reference.field : undefined
    const onDelete = typeof reference === "object" && reference !== null && !Array.isArray(reference) ? reference.onDelete ?? "cascade" : undefined
    if (typeof model !== "string" || typeof target !== "string" || (onDelete !== "cascade" && onDelete !== "set null")) {
      throw fail(`${label}.references must be an inline object, such as \`{ model: "user", field: "id", onDelete: "cascade" }\``)
    }
    spec.references = { model, field: target, onDelete }
  }
  return spec
}

/** The `additionalFields` of each core model, which `authDatabase()` adds as columns. */
export function readAuthAdditionalFields(body: ObjectExpression | undefined): AuthSchemaOptions["additionalFields"] {
  const result: NonNullable<AuthSchemaOptions["additionalFields"]> = {}
  for (const model of authCoreModels) {
    const config = objectLiteral(readObjectPropertyValue(body, model))
    const value = readObjectPropertyValue(config, "additionalFields")
    if (!value) continue
    const fields = objectLiteral(unwrapExpression(value))
    if (!fields) throw authDatabaseAdditionalFieldsError(`${model}.additionalFields must be an inline object literal, so the Auth Vite plugin can add its columns`)
    const entries = readObjectEntries(fields)
    if (entries.some(entry => !entry.key)) throw authDatabaseAdditionalFieldsError(`${model}.additionalFields must use static keys`)
    if (entries.length) result[model] = Object.fromEntries(entries.map(entry => [entry.key, readAdditionalField(entry.value, entry.key, `${model}.additionalFields.${entry.key}`)]))
  }
  return Object.keys(result).length ? result : undefined
}

/** Object entries. `key` is empty for spread and computed keys. `value` is undefined for methods and accessors. */
export function readObjectEntries(body: ObjectExpression | undefined): Array<{ key: string; value: Expression | undefined }> {
  if (!body) return []
  return objectProperties(body).map(property => ({
    key: property.computed ? "" : property.key ?? "",
    value: property.node.type === "Property" && property.node.kind === "init" && !property.node.method ? property.value : undefined,
  }))
}

export function readObjectPropertyValue(body: ObjectExpression | undefined, property: string): Expression | undefined {
  return readObjectEntries(body).findLast(entry => entry.key === property)?.value
}

export function hasObjectProperty(body: ObjectExpression | undefined, property: string): boolean {
  return readObjectEntries(body).some(entry => entry.key === property)
}

export function objectLiteral(value: Expression | undefined): ObjectExpression | undefined {
  return value?.type === "ObjectExpression" ? value : undefined
}

export function readStaticBooleanLiteral(expression: Expression | undefined): boolean | undefined {
  const value = expression && staticValue(expression)
  return typeof value === "boolean" ? value : undefined
}

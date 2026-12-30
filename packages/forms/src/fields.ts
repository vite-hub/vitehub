import { isPlainRecord } from "@vite-hub/internal/object"
import { standardIssuePath } from "@vite-hub/internal/standard-schema"

import { formSubmitError, type FormSubmitError } from "./client.ts"
import { formsDiagnostics } from "./errors.ts"
import { unwrap } from "./schema.ts"

import type { StandardJSONSchemaV1, StandardSchemaV1 } from "@standard-schema/spec"
import type { FormIssue } from "./client.ts"
import type { SchemaNode } from "./schema.ts"

/** A form from `defineForm()`, or a plain Standard Schema, such as the input of an Agent tool. */
export type FormSource<TSchema extends StandardSchemaV1 = StandardSchemaV1> = TSchema | { readonly "~form": true, readonly options: { readonly schema: TSchema } }

/** One field of a flat form: what every surface can draw, from a web form to a Slack modal. */
export interface FormField {
  name: string
  type: "string" | "number" | "integer" | "boolean"
  /** `v.title()`, or the JSON Schema `title`, else the name in words. */
  label: string
  description?: string
  required: boolean
  /** Keep an empty text control when the UI allows it but the schema needs the key. */
  preserveEmptyText?: true
  format?: "email" | "uri" | "date" | "date-time"
  /** The values of a choice, with their type. */
  options?: readonly (string | number)[]
  minLength?: number
  maxLength?: number
  minimum?: number
  maximum?: number
}

interface FieldProblem {
  field: string
  found: string
}

type FieldBase = Pick<FormField, "name" | "label" | "required" | "description">

interface ListField {
  name: string
  required: boolean
  item: FormField
}

interface CollectedFields {
  readonly fields: readonly FormField[]
  readonly lists: readonly ListField[]
  readonly problems: readonly FieldProblem[]
}

const collectedFieldsCache = new WeakMap<object, Readonly<CollectedFields>>()

const formats = new Set(["email", "uri", "date", "date-time"])
const longTextKeys = /^(message|details|description|text|body|comment|feedback|workflow|notes?)$/i

export function schemaOf<TSchema extends StandardSchemaV1>(source: FormSource<TSchema>): TSchema {
  return "~form" in source ? source.options.schema : source
}

function humanize(key: string): string {
  const words = key.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").trim().toLowerCase()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/** A string field that people write a few lines in: named like `message`, or longer than 200 characters. */
export function isLongText(field: Pick<FormField, "name" | "maxLength">): boolean {
  return longTextKeys.test(field.name) || (field.maxLength !== undefined && field.maxLength > 200)
}

const isChoice = (value: unknown): value is string | number => typeof value === "string" || typeof value === "number"
const read = (value: object, key: string): unknown => Reflect.get(value, key)
const readNumber = (value: object, key: string): number | undefined => {
  const found = read(value, key)
  return typeof found === "number" ? found : undefined
}
const readNonEmptyString = (value: object, key: string): string | undefined => {
  const found = read(value, key)
  return typeof found === "string" && found ? found : undefined
}

function optional<T extends object>(value: T): Partial<T> {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)) as Partial<T>
}

function choiceType(options: readonly (string | number)[]): FormField["type"] {
  return options.every(option => typeof option === "string") ? "string" : "number"
}

function describeJsonType(property: object): string {
  const type = read(property, "type")
  if (type === "object") return "a nested object"
  if (type === "array") return "a list"
  if (Array.isArray(read(property, "anyOf")) || Array.isArray(read(property, "oneOf")) || Array.isArray(type)) return "a union of types"
  return typeof type === "string" ? `a ${type}` : "a value with no single type"
}

function jsonOptions(property: object): (string | number)[] | undefined {
  const list = read(property, "enum")
  if (Array.isArray(list)) return list.every(isChoice) ? list : undefined
  const union = read(property, "anyOf") ?? read(property, "oneOf")
  if (!Array.isArray(union) || !union.length) return undefined
  const values = union.map((member: unknown) => member && typeof member === "object" ? read(member, "const") : undefined)
  return values.every(isChoice) ? values : undefined
}

function jsonField(property: object, base: FieldBase): FormField | undefined {
  const options = jsonOptions(property)
  const type = read(property, "type")
  if (options) return { ...base, type: choiceType(options), options }
  if (type === "string") {
    const format = readNonEmptyString(property, "format")
    return { ...base, type, ...optional({ format: format && formats.has(format) ? format as FormField["format"] : undefined, minLength: readNumber(property, "minLength"), maxLength: readNumber(property, "maxLength") }) }
  }
  if (type === "number" || type === "integer") return { ...base, type, ...optional({ minimum: readNumber(property, "minimum"), maximum: readNumber(property, "maximum") }) }
  if (type === "boolean") return { ...base, type }
  return undefined
}

const unrepresentableField = "x-vitehub-unrepresentable"

function hasUnrepresentableSchema(schema: unknown): boolean {
  return !!schema && typeof schema === "object" && (read(schema, unrepresentableField) === true || Object.values(schema).some(hasUnrepresentableSchema))
}

function fromJsonSchema(schema: unknown, recovered = false): CollectedFields {
  if (!schema || typeof schema !== "object" || read(schema, "type") !== "object") {
    return { fields: [], lists: [], problems: [{ field: "", found: schema && typeof schema === "object" ? describeJsonType(schema) : "not a JSON Schema" }] }
  }
  const properties = read(schema, "properties")
  const required = read(schema, "required")
  const names = Array.isArray(required) ? required : []
  const fields: FormField[] = []
  const lists: ListField[] = []
  const problems: FieldProblem[] = []
  for (const [name, property] of Object.entries(properties && typeof properties === "object" ? properties : {})) {
    if (!property || typeof property !== "object") continue
    if (recovered && hasUnrepresentableSchema(property)) {
      problems.push({ field: name, found: "a field with no JSON Schema" })
      continue
    }
    const base = { name, label: readNonEmptyString(property, "title") ?? humanize(name), required: names.includes(name), ...optional({ description: readNonEmptyString(property, "description") }) }
    const field = jsonField(property, base)
    if (field) {
      fields.push(field)
      continue
    }
    const items = read(property, "type") === "array" && !Array.isArray(read(property, "prefixItems")) ? read(property, "items") : undefined
    const item = items && typeof items === "object" ? jsonField(items, { ...base, required: true }) : undefined
    if (item) lists.push({ name, required: base.required, item })
    problems.push({ field: name, found: describeJsonType(property) })
  }
  return { fields, lists, problems }
}

const valibotKinds = new Map<string, string>([
  ["object", "a nested object"],
  ["strict_object", "a nested object"],
  ["loose_object", "a nested object"],
  ["object_with_rest", "a nested object"],
  ["record", "a record"],
  ["array", "a list"],
  ["tuple", "a list"],
  ["union", "a union of types"],
  ["variant", "a union of types"],
  ["date", "a Date object"],
  ["file", "a file"],
  ["blob", "a file"],
])

const valibotObjects = new Set(["object", "strict_object", "loose_object", "object_with_rest"])
const valibotOmittableKeys = new Set(["optional", "exact_optional", "nullish"])

function valibotField(name: string, entry: SchemaNode): FormField | undefined {
  const { node, required, actions } = unwrap(entry)
  const action = (type: string) => actions.find(item => item.type === type)
  const requirement = (type: string) => {
    const value = action(type)?.requirement
    return typeof value === "number" ? value : undefined
  }
  const base = { name, label: action("title")?.title ?? humanize(name), required, ...optional({ description: action("description")?.description }) }
  if (node.type === "boolean") return { ...base, type: "boolean" }
  if (node.type === "number") return { ...base, type: action("integer") ? "integer" : "number", ...optional({ minimum: requirement("min_value"), maximum: requirement("max_value") }) }
  if (node.type === "picklist" || node.type === "enum") {
    const options = (node.options ?? []).filter(isChoice)
    return { ...base, type: choiceType(options), options }
  }
  if (node.type === "string") {
    const format = action("email") ? "email" : action("url") ? "uri" : action("iso_date") ? "date" : action("iso_timestamp") ? "date-time" : undefined
    const preserveEmptyText = !required && !valibotOmittableKeys.has(entry.type)
    return { ...base, type: "string", ...(preserveEmptyText ? { preserveEmptyText: true } : {}), ...optional({ format, minLength: requirement("min_length"), maxLength: requirement("max_length") }) }
  }
  return undefined
}

function fromValibot(root: SchemaNode): CollectedFields {
  if (!valibotObjects.has(root.type) || !root.entries) return { fields: [], lists: [], problems: [{ field: "", found: valibotKinds.get(root.type) ?? `a ${root.type} schema` }] }
  const fields: FormField[] = []
  const lists: ListField[] = []
  const problems: FieldProblem[] = []
  for (const [name, entry] of Object.entries(root.entries)) {
    const field = valibotField(name, entry)
    if (field) {
      fields.push(field)
      continue
    }
    const { node } = unwrap(entry)
    const item = node.type === "array" && node.item ? valibotField(name, node.item) : undefined
    const required = !valibotOmittableKeys.has(entry.type) && entry.fallback === undefined
    if (item) lists.push({ name, required, item: { ...item, required: true } })
    problems.push({ field: name, found: valibotKinds.get(node.type) ?? `a ${node.type} schema` })
  }
  return { fields, lists, problems }
}

function computeCollectedFields(schema: StandardSchemaV1): Readonly<CollectedFields> {
  const standard: StandardSchemaV1.Props & Partial<StandardJSONSchemaV1.Props> = schema["~standard"]
  if (standard.jsonSchema) {
    let json: unknown
    let recovered = false
    try {
      json = standard.jsonSchema.input({ target: "draft-2020-12" })
    }
    catch (error) {
      const problem = { field: "", found: `a schema with no JSON Schema (${error instanceof Error ? error.message : String(error)})` }
      if (standard.vendor !== "zod") return { fields: [], lists: [], problems: [problem] }
      try {
        const libraryOptions = { unrepresentable: () => ({ [unrepresentableField]: true }) }
        json = standard.jsonSchema.input({ target: "draft-2020-12", libraryOptions })
        recovered = true
      }
      catch {
        return { fields: [], lists: [], problems: [problem] }
      }
    }
    return fromJsonSchema(json, recovered)
  }
  // SAFETY: the vendor identifies Valibot, whose schemas are plain objects of this shape.
  if (standard.vendor === "valibot") return fromValibot(schema as unknown as SchemaNode)
  return { fields: [], lists: [], problems: [{ field: "", found: `a ${standard.vendor} schema with no JSON Schema` }] }
}

/** The fields that a surface can draw, and the fields that it cannot. */
export function collectFields(source: FormSource): Readonly<CollectedFields> {
  const schema = schemaOf(source)
  const cached = collectedFieldsCache.get(schema)
  if (cached) return cached
  const collected = computeCollectedFields(schema)
  collectedFieldsCache.set(schema, collected)
  return collected
}

/** Throws `FORMS_FIELD_NOT_DRAWABLE` for a field that `surface` cannot draw. */
export function unsupportedField(problem: FieldProblem, surface: string, takes: string): Error {
  return formsDiagnostics.FORMS_FIELD_NOT_DRAWABLE({ field: problem.field, found: problem.found, surface, takes })
}

function cloneField(field: FormField): FormField {
  return field.options ? { ...field, options: [...field.options] } : { ...field }
}

/**
 * The fields of a flat form, in order, from a Valibot object schema, or from any Standard Schema with a Standard JSON
 * Schema, such as a Zod object. Each field is text, a number, a whole number, true or false, or a choice. Every
 * surface draws the same fields: a web form, an MCP elicitation, and a chat modal. Throws `FORMS_FIELD_NOT_DRAWABLE` for a nested
 * object, a list, a union, or a root that is not an object.
 */
export function formFields(source: FormSource): FormField[] {
  const { fields, problems } = collectFields(source)
  const [problem] = problems
  if (problem) throw unsupportedField(problem, "A form", "a flat object of text, numbers, true or false, and choices")
  return fields.map(cloneField)
}

/**
 * The value of a control, which is text, as the type of its field. `undefined` leaves the field out: an empty number,
 * choice, or text whose key can be left out. Text that needs a key stays `""` when empty.
 */
export function decodeFieldValue(field: FormField, value: unknown): unknown {
  if (field.type === "boolean") {
    if (value === undefined || value === "" || value === "false") return false
    return value === "on" || value === "true" ? true : value
  }
  if (typeof value !== "string") return value
  if (field.options) {
    const option = field.options.find(option => String(option) === value)
    return option === undefined && value === "" ? undefined : option ?? value
  }
  if (field.type === "number" || field.type === "integer") return value === "" ? undefined : Number(value)
  return value === "" && !field.required && !field.preserveEmptyText ? undefined : value
}

/**
 * Decodes the text of HTML controls to the types of the schema fields, in place: numbers, true or false, and choices.
 * A list of these, such as a checkbox group, becomes an array: one value is `[value]`, and no value of a required
 * list is `[]`. Validation still checks every decoded value. Other fields that no surface can draw stay as they are,
 * and each supported field decodes when the schema converter provides its field schema.
 */
export function coerceFormFields(schema: StandardSchemaV1, values: Record<string, unknown>): void {
  const { fields, lists } = collectFields(schema)
  for (const field of fields) {
    const value = decodeFieldValue(field, values[field.name])
    if (value === undefined) delete values[field.name]
    else values[field.name] = value
  }
  for (const { name, required, item } of lists) {
    const value = values[name]
    if (value === undefined) {
      if (required) values[name] = []
      continue
    }
    values[name] = (Array.isArray(value) ? value : [value]).map(entry => decodeFieldValue(item, entry)).filter(entry => entry !== undefined)
  }
}

export function isJsonValue(
  value: unknown,
  isAllowedObject: (candidate: unknown) => boolean = isPlainRecord,
  ancestors = new Set<object>(),
): boolean {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true
  if (typeof value === "number") return Number.isFinite(value)
  if (typeof value !== "object" || ancestors.has(value)) return false
  if (!Array.isArray(value) && !isAllowedObject(value)) return false
  ancestors.add(value)
  const accepted = (Array.isArray(value) ? Array.from(value) : Object.values(value)).every(entry => isJsonValue(entry, isAllowedObject, ancestors))
  ancestors.delete(value)
  return accepted
}

function jsonData<T>(value: T): { value: T } | undefined {
  try {
    // SAFETY: The schema produced T, and isJsonValue checks its nested values before the JSON round trip.
    return isJsonValue(value) ? { value: JSON.parse(JSON.stringify(value)) as T } : undefined
  }
  catch {
    return undefined
  }
}

/**
 * Validates values with the schema of a form, the same check that the form route runs. Returns `[undefined, data]`
 * with the JSON output, or `[error]` where `error.issues` holds the problem of each field, as a 400 of the route.
 */
export async function checkForm<TSchema extends StandardSchemaV1>(source: FormSource<TSchema>, values: unknown): Promise<[FormSubmitError, undefined] | [undefined, StandardSchemaV1.InferOutput<TSchema>]> {
  const schema = schemaOf(source)
  const result = await schema["~standard"].validate(values)
  if (result.issues) {
    return [formSubmitError("Check the form and try again.", 400, result.issues.map((issue): FormIssue => ({ message: issue.message, path: standardIssuePath(issue) }))), undefined]
  }
  const data = jsonData(result.value as StandardSchemaV1.InferOutput<TSchema>)
  if (!data) return [formSubmitError("Check the form and try again.", 400, [{ message: "The form schema must return JSON data: plain objects, arrays, strings, finite numbers, booleans, or null.", path: [] }]), undefined]
  return [undefined, data.value]
}

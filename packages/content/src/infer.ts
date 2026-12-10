/**
 * `vitehub content infer`: read existing files and describe the fields that they share, as the `documents()` call
 * that would define them. It reads files and writes none. It needs no running app.
 *
 * A field type is the most common type among the files that have the key. Null adds nullability, and empty lists do
 * not vote on element type. Files that use another type are listed as conflicts. A key that some files lack is optional.
 */
import { readdir, readFile } from "node:fs/promises"
import { join } from "node:path"

import { isPlainRecord } from "@vite-hub/internal/object"

import { compileDocumentsPath, parseDocumentFile } from "./documents.ts"
import { contentErrorDiagnostics } from "./error-diagnostics.ts"

import type { CompiledDocumentsPath, ContentFormat } from "./documents.ts"

export type ContentInferredType = "array" | "boolean" | "date" | "null" | "number" | "object" | "string" | "string[]"
type ObservedType = ContentInferredType | "empty[]"

export interface ContentInferredField {
  /** Files whose value has another type, keyed by that type. Absent when every file agrees. */
  conflicts?: Record<string, string[]>
  name: string
  /** Present when the field accepts null in addition to its inferred type. */
  nullable?: true
  required: boolean
  type: ContentInferredType
}

export interface ContentInferResult {
  /** The `documents()` call for these files. */
  block: string
  fields: ContentInferredField[]
  files: number
  format: ContentFormat
  path: string
  /** Files that could not be read as the format of the pattern, with the reason. */
  skipped: Array<{ file: string, reason: string }>
  titleField?: string
}

const isoDate = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/
const titleKeys = ["title", "name", "label", "heading"]
const zodTypes = new Map<ContentInferredType, string>([
  ["array", "z.array(z.unknown())"],
  ["boolean", "z.boolean()"],
  ["date", "z.coerce.date()"],
  ["null", "z.null()"],
  ["number", "z.number()"],
  ["object", "z.record(z.string(), z.unknown())"],
  ["string", "z.string()"],
  ["string[]", "z.array(z.string())"],
])

function typeOf(value: unknown): ObservedType | undefined {
  if (value === null) return "null"
  if (typeof value === "string") return isoDate.test(value) && Number.isFinite(Date.parse(value)) ? "date" : "string"
  if (typeof value === "number") return "number"
  if (typeof value === "boolean") return "boolean"
  if (Array.isArray(value)) return !value.length ? "empty[]" : value.every(item => typeof item === "string") ? "string[]" : "array"
  if (isPlainRecord(value)) return "object"
  return undefined
}

function fieldLine(field: ContentInferredField): string {
  const zod = zodTypes.get(field.type)!
  return `    ${field.name}: ${zod}${field.nullable ? ".nullable()" : ""}${field.required ? "" : ".optional()"},`
}

function keyName(name: string): string {
  return /^[A-Za-z_$][\w$]*$/.test(name) ? name : JSON.stringify(name)
}

/** Describe the fields of already parsed documents, one record of fields for each file. */
export function inferFields(documents: ReadonlyArray<{ file: string, fields: Record<string, unknown> }>): ContentInferredField[] {
  const seen = new Map<string, Map<ObservedType, string[]>>()
  const present = new Map<string, number>()
  for (const { file, fields } of documents) {
    for (const [name, value] of Object.entries(fields)) {
      const type = typeOf(value)
      if (!type) continue
      present.set(name, (present.get(name) ?? 0) + 1)
      const types = seen.get(name) ?? new Map<ObservedType, string[]>()
      const files = types.get(type) ?? []
      files.push(file)
      types.set(type, files)
      seen.set(name, types)
    }
  }
  return [...seen].sort(([a], [b]) => a.localeCompare(b)).map(([name, types]) => {
    const nullable = types.delete("null")
    const empty = types.get("empty[]")
    const hasListEvidence = types.has("string[]") || types.has("array")
    const evidence = [...types].filter((entry): entry is [ContentInferredType, string[]] => entry[0] !== "empty[]")
    if (empty && !hasListEvidence) evidence.push(["array", empty])
    const ranked = evidence.sort(([typeA, filesA], [typeB, filesB]) => filesB.length - filesA.length || typeA.localeCompare(typeB))
    const field: ContentInferredField = { name, required: present.get(name) === documents.length, type: ranked[0]?.[0] ?? "null" }
    if (nullable && field.type !== "null") field.nullable = true
    if (ranked.length > 1) {
      const conflicts = Object.fromEntries(ranked.slice(1))
      if (empty && hasListEvidence && field.type !== "array" && field.type !== "string[]") {
        conflicts.array = [...(conflicts.array ?? []), ...empty].sort()
      }
      field.conflicts = conflicts
    }
    return field
  })
}

async function matchingFiles(cwd: string, compiled: CompiledDocumentsPath, depth: number): Promise<string[]> {
  const matches: string[] = []
  async function walk(prefix: string, remaining: number): Promise<void> {
    const entries = await readdir(join(cwd, prefix), { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT" || error.code === "ENOTDIR") return []
      throw error
    })
    for (const entry of entries) {
      const path = `${prefix}${entry.name}`
      if (entry.isFile() && compiled.match(path)) matches.push(path)
      if (entry.isDirectory() && remaining > 1) await walk(`${path}/`, remaining - 1)
    }
  }
  await walk(compiled.base, depth)
  return matches.sort()
}

/** Read the files that match `pattern` under `cwd` and infer the `documents()` fields they share. */
export async function inferCollection(pattern: string, cwd: string): Promise<ContentInferResult> {
  const compiled = compileDocumentsPath(pattern)
  const { format } = compiled
  const segments = pattern.replace(/^\.?\/+/, "").slice(compiled.base.length).split("/")
  const matches = await matchingFiles(cwd, compiled, segments.includes("**") ? Infinity : segments.length)
  if (!matches.length) throw contentErrorDiagnostics.CONTENT_INFER_NO_MATCH({ pattern })
  const documents: Array<{ file: string, fields: Record<string, unknown> }> = []
  const skipped: ContentInferResult["skipped"] = []
  for (const file of matches) {
    const parsed = parseDocumentFile(await readFile(join(cwd, file), "utf8"), format)
    if ("frontmatter" in parsed) documents.push({ file, fields: parsed.frontmatter })
    else skipped.push({ file, reason: parsed.issues.map(issue => issue.message).join(" ") })
  }
  const fields = inferFields(documents)
  const titleField = titleKeys.find(key => fields.some(field => field.name === key && field.type === "string"))
  const lines = [
    "documents({",
    `  path: ${JSON.stringify(pattern)},`,
    ...titleField ? [`  titleField: ${JSON.stringify(titleField)},`] : [],
    "  fields: {",
    ...fields.map(field => fieldLine({ ...field, name: keyName(field.name) })),
    "  },",
    "})",
  ]
  const result: ContentInferResult = { block: lines.join("\n"), fields, files: documents.length, format, path: pattern, skipped }
  if (titleField) result.titleField = titleField
  return result
}

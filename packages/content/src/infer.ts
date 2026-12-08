/**
 * `vitehub content infer`: read existing files and describe the fields that they share, as the `documents()` call
 * that would define them. It reads files and writes none. It needs no running app.
 *
 * A field type is the most common type among the files that have the key. Files that use another type are listed as
 * conflicts. A key that some files do not have is optional.
 */
import { glob, readFile } from "node:fs/promises"
import { extname } from "node:path"

import { isPlainRecord } from "@vite-hub/internal/object"

import { contentFormatOf, parseDocumentFile } from "./documents.ts"
import { contentErrorDiagnostics } from "./error-diagnostics.ts"

import type { ContentFormat } from "./documents.ts"

export type ContentInferredType = "array" | "boolean" | "date" | "number" | "object" | "string" | "string[]"

export interface ContentInferredField {
  /** Files whose value has another type, keyed by that type. Absent when every file agrees. */
  conflicts?: Record<string, string[]>
  name: string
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
  ["number", "z.number()"],
  ["object", "z.record(z.string(), z.unknown())"],
  ["string", "z.string()"],
  ["string[]", "z.array(z.string())"],
])

function typeOf(value: unknown): ContentInferredType | undefined {
  if (value === null || value === undefined) return undefined
  if (typeof value === "string") return isoDate.test(value) ? "date" : "string"
  if (typeof value === "number") return "number"
  if (typeof value === "boolean") return "boolean"
  if (Array.isArray(value)) return value.every(item => typeof item === "string") ? "string[]" : "array"
  if (isPlainRecord(value)) return "object"
  return undefined
}

function fieldLine(field: ContentInferredField): string {
  const zod = zodTypes.get(field.type)!
  return `    ${field.name}: ${zod}${field.required ? "" : ".optional()"},`
}

function keyName(name: string): string {
  return /^[A-Za-z_$][\w$]*$/.test(name) ? name : JSON.stringify(name)
}

/** Describe the fields of already parsed documents, one record of fields for each file. */
export function inferFields(documents: ReadonlyArray<{ file: string, fields: Record<string, unknown> }>): ContentInferredField[] {
  const seen = new Map<string, Map<ContentInferredType, string[]>>()
  const present = new Map<string, number>()
  for (const { file, fields } of documents) {
    for (const [name, value] of Object.entries(fields)) {
      const type = typeOf(value)
      if (!type) continue
      present.set(name, (present.get(name) ?? 0) + 1)
      const types = seen.get(name) ?? new Map<ContentInferredType, string[]>()
      types.set(type, [...types.get(type) ?? [], file])
      seen.set(name, types)
    }
  }
  return [...seen].sort(([a], [b]) => a.localeCompare(b)).map(([name, types]) => {
    const ranked = [...types].sort(([typeA, filesA], [typeB, filesB]) => filesB.length - filesA.length || typeA.localeCompare(typeB))
    const field: ContentInferredField = { name, required: present.get(name) === documents.length, type: ranked[0]![0] }
    if (ranked.length > 1) field.conflicts = Object.fromEntries(ranked.slice(1).map(([other, files]) => [other, files]))
    return field
  })
}

/** Read the files that match `pattern` under `cwd` and infer the `documents()` fields they share. */
export async function inferCollection(pattern: string, cwd: string): Promise<ContentInferResult> {
  const format = contentFormatOf(extname(pattern))
  const matches: string[] = []
  for await (const file of glob(pattern, { cwd })) matches.push(file.split("\\").join("/"))
  matches.sort()
  if (!matches.length) throw contentErrorDiagnostics.CONTENT_R0069({ message: `[vitehub] vitehub content infer found no file for ${JSON.stringify(pattern)}. Pass a glob such as 'posts/**/*.md', relative to the working folder.` })
  const documents: Array<{ file: string, fields: Record<string, unknown> }> = []
  const skipped: ContentInferResult["skipped"] = []
  for (const file of matches) {
    const parsed = parseDocumentFile(await readFile(`${cwd}/${file}`, "utf8"), format)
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

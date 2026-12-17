/**
 * Single-pass NDJSON line scanning, guarded JSON parsing, copy-on-write content bounding,
 * and diff/patch normalization for `@vite-hub/agent/sessions`.
 *
 * Invariants:
 * - Line scanning skips blank, non-object, and truncated trailing JSON lines without
 *   splitting the full transcript into an array or retaining parsed lines.
 * - `parseJson` and `parseJsonRecord` reject strings that cannot be valid RFC 8259 JSON
 *   before calling `JSON.parse`, while preserving exact parse results for all valid JSON.
 * - `readRecord` and `list` return shared empty sentinels for read-only lookups; callers
 *   that expose a fallback object on a returned session must use `ownRecord`.
 * - Does not own provider-specific session state machines or Invocation persistence.
 */
import { isRecord } from "@vite-hub/internal/object"

export type JsonRecord = Record<string, unknown>
export interface FileChange { path: string, kind: string, diff: string }
export interface JsonLineCursor { offset: number }

export const MAX_CONTENT_LENGTH = 32 * 1024
export const MAX_METADATA_LENGTH = 512
export const EPOCH_TIMESTAMP = "1970-01-01T00:00:00.000Z"
export const EMPTY_RECORD: JsonRecord = {}

const EMPTY_LIST: readonly unknown[] = []
const applyPatchBeginMarker = "*** Begin Patch"
const applyPatchEndMarker = "*** End Patch"
const applyPatchFilePattern = /^\*\*\* (Add|Update|Delete) File: (.+)$/
const applyPatchMovePattern = /^\*\*\* Move to: (.+)$/
const unifiedDiffRangePattern = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/

function isLineJsonWhitespace(code: number): boolean {
  return code === 32 || code === 9 || code === 13
}

function isAsciiTrimWhitespace(code: number): boolean {
  return code === 32 || code === 9 || code === 13 || code === 11 || code === 12
}

function isJsonWhitespace(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13
}

function isDiffLineCode(code: number): boolean {
  return code === 32 || code === 43 || code === 45
}

export function firstNonEmptyLine(text: string): { line: string, nextOffset: number } | undefined {
  const length = text.length
  let start = 0
  while (start < length) {
    const newline = text.indexOf("\n", start)
    const end = newline === -1 ? length : newline
    const nextOffset = newline === -1 ? length : newline + 1
    let left = start
    while (left < end && isAsciiTrimWhitespace(text.charCodeAt(left))) left++
    if (left < end) {
      if (text.charCodeAt(left) > 127) {
        const trimmed = text.slice(left, end).trim()
        if (trimmed) return { line: trimmed, nextOffset }
      }
      else {
        return { line: text.slice(left, end), nextOffset }
      }
    }
    if (newline === -1) break
    start = nextOffset
  }
}

export function parseObjectSlice(raw: string): JsonRecord | undefined {
  try {
    const parsed: unknown = JSON.parse(raw)
    return isRecord(parsed) ? parsed : undefined
  }
  catch {
    return undefined
  }
}

export function nextRawJsonObject(text: string, cursor: JsonLineCursor): string | undefined {
  const length = text.length
  let start = cursor.offset
  while (start < length) {
    const newline = text.indexOf("\n", start)
    let end = newline === -1 ? length : newline
    const nextOffset = newline === -1 ? length : newline + 1
    let left = start
    if (left < end && text.charCodeAt(left) !== 123) {
      while (left < end && isLineJsonWhitespace(text.charCodeAt(left))) left++
    }
    if (left < end && text.charCodeAt(left) === 123) {
      if (text.charCodeAt(end - 1) !== 125) {
        while (end > left && isLineJsonWhitespace(text.charCodeAt(end - 1))) end--
      }
      if (text.charCodeAt(end - 1) === 125) {
        cursor.offset = nextOffset
        return text.slice(left, end)
      }
    }
    start = nextOffset
  }
  cursor.offset = length
  return undefined
}

export function nextJsonRecord(text: string, cursor: JsonLineCursor): JsonRecord | undefined {
  for (let raw = nextRawJsonObject(text, cursor); raw !== undefined; raw = nextRawJsonObject(text, cursor)) {
    const parsed = parseObjectSlice(raw)
    if (parsed) return parsed
  }
  return undefined
}

export function readRecord(value: unknown): JsonRecord {
  return isRecord(value) ? value : EMPTY_RECORD
}

export function ownRecord(value: unknown): JsonRecord {
  return isRecord(value) ? value : {}
}

export function string(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined
}

export function number(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined
}

export function list(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : EMPTY_LIST
}

export function parseJsonRecord(value: unknown): JsonRecord | undefined {
  if (isRecord(value)) return value
  if (typeof value !== "string") return undefined
  let start = 0
  let end = value.length
  while (start < end && isJsonWhitespace(value.charCodeAt(start))) start++
  if (start >= end || value.charCodeAt(start) !== 123) return undefined
  while (end > start && isJsonWhitespace(value.charCodeAt(end - 1))) end--
  if (value.charCodeAt(end - 1) !== 125) return undefined
  return parseObjectSlice(start === 0 && end === value.length ? value : value.slice(start, end))
}

export function parseJson(value: unknown): unknown {
  if (typeof value !== "string") return value
  let start = 0
  let end = value.length
  while (start < end && isJsonWhitespace(value.charCodeAt(start))) start++
  if (start >= end) return value
  while (end > start && isJsonWhitespace(value.charCodeAt(end - 1))) end--
  const first = value.charCodeAt(start)
  const last = value.charCodeAt(end - 1)
  if (first === 123) {
    if (last !== 125) return value
  }
  else if (first === 91) {
    if (last !== 93) return value
  }
  else if (first === 34) {
    if (end - start < 2 || last !== 34) return value
  }
  else if (first === 45 || (first >= 48 && first <= 57)) {
    if (last < 48 || last > 57) return value
  }
  else if (first === 116) {
    return end - start === 4 && value.startsWith("true", start) ? true : value
  }
  else if (first === 102) {
    return end - start === 5 && value.startsWith("false", start) ? false : value
  }
  else if (first === 110) {
    return end - start === 4 && value.startsWith("null", start) ? null : value
  }
  else {
    return value
  }
  try {
    return JSON.parse(start === 0 && end === value.length ? value : value.slice(start, end))
  }
  catch {
    return value
  }
}

export function joinPartsText(parts: readonly unknown[]): string {
  if (parts.length === 0) return ""
  if (parts.length === 1) return string(readRecord(parts[0]).text) ?? ""
  let text = ""
  for (let index = 0; index < parts.length; index++) {
    const partText = string(readRecord(parts[index]).text)
    if (partText) text += partText
  }
  return text
}

export function joinReasoningParts(summary: readonly unknown[], content: readonly unknown[]): string {
  let text = ""
  for (let index = 0; index < summary.length; index++) {
    const partText = string(readRecord(summary[index]).text)
    if (partText) text = text ? `${text}\n\n${partText}` : partText
  }
  for (let index = 0; index < content.length; index++) {
    const partText = string(readRecord(content[index]).text)
    if (partText) text = text ? `${text}\n\n${partText}` : partText
  }
  return text
}

export function bounded(value: string, limit = MAX_CONTENT_LENGTH): string {
  if (value.length <= limit) return value
  return `${value.slice(0, limit)}\n… ${value.length - limit} more characters`
}

export function boundedValue(value: unknown): unknown {
  if (typeof value === "string") return bounded(value)
  if (Array.isArray(value)) {
    let copy: unknown[] | undefined
    for (let index = 0; index < value.length; index++) {
      const item = value[index]
      const next = boundedValue(item)
      if (copy) copy.push(next)
      else if (next !== item) {
        copy = value.slice(0, index)
        copy.push(next)
      }
    }
    return copy ?? value
  }
  if (isRecord(value)) {
    let copy: JsonRecord | undefined
    for (const key in value) {
      if (!Object.hasOwn(value, key)) continue
      const item = value[key]
      const next = boundedValue(item)
      if (copy) copy[key] = next
      else if (next !== item) {
        copy = {}
        for (const prior in value) {
          if (prior === key) break
          if (Object.hasOwn(value, prior)) copy[prior] = value[prior]
        }
        copy[key] = next
      }
    }
    return copy ?? value
  }
  return value
}

export function relativePath(path: string, cwd: string | undefined): string {
  if (!cwd || !path.startsWith(`${cwd}/`)) return path.replace(/^\/+/, "")
  return path.slice(cwd.length + 1)
}

function countLines(text: string): number {
  let count = 1
  let index = text.indexOf("\n")
  while (index !== -1) {
    count++
    index = text.indexOf("\n", index + 1)
  }
  return count
}

export function addedFileDiff(content: string): string {
  const body = content.endsWith("\n") ? content.slice(0, -1) : content
  return `@@ -0,0 +1,${countLines(body)} @@\n+${body.replaceAll("\n", "\n+")}\n`
}

export function deletedFileDiff(content: string): string {
  const body = content.endsWith("\n") ? content.slice(0, -1) : content
  return `@@ -1,${countLines(body)} +0,0 @@\n-${body.replaceAll("\n", "\n-")}\n`
}

export function extractApplyPatch(command: string): string | undefined {
  const start = command.indexOf(applyPatchBeginMarker)
  if (start === -1) return undefined
  const end = command.indexOf(applyPatchEndMarker, start + applyPatchBeginMarker.length)
  if (end === -1) return undefined
  return command.slice(start, end + applyPatchEndMarker.length)
}

export function applyPatchChanges(patch: string, cwd: string | undefined): FileChange[] {
  const changes: { kind: string, path: string, movePath?: string, hunks: string[] }[] = []
  let current: (typeof changes)[number] | undefined
  let hunk: { header: string, lines: string[], oldLines: number, newLines: number } | undefined
  const closeHunk = () => {
    if (!current || !hunk?.lines.length) return
    current.hunks.push(`@@ -${hunk.oldLines ? 1 : 0},${hunk.oldLines} +${hunk.newLines ? 1 : 0},${hunk.newLines} @@${hunk.header ? ` ${hunk.header}` : ""}\n${hunk.lines.join("\n")}\n`)
    hunk = undefined
  }
  let start = 0
  const length = patch.length
  while (start <= length) {
    const newline = patch.indexOf("\n", start)
    const end = newline === -1 ? length : newline
    const line = patch.slice(start, end)
    if (line.startsWith("*** ")) {
      const file = applyPatchFilePattern.exec(line)
      if (file) {
        closeHunk()
        current = { kind: file[1]!.toLowerCase(), path: relativePath(file[2]!.trim(), cwd), hunks: [] }
        changes.push(current)
      }
      else if (current && line !== applyPatchEndMarker && line !== "*** End of File") {
        const move = applyPatchMovePattern.exec(line)
        if (move) current.movePath = relativePath(move[1]!.trim(), cwd)
      }
    }
    else if (current) {
      if (line.startsWith("@@")) {
        closeHunk()
        hunk = { header: line.replace(/^@@\s*/, ""), lines: [], oldLines: 0, newLines: 0 }
      }
      else if (line.length > 0) {
        const first = line.charCodeAt(0)
        if (isDiffLineCode(first)) {
          hunk ??= { header: "", lines: [], oldLines: 0, newLines: 0 }
          if (first !== 43) hunk.oldLines++
          if (first !== 45) hunk.newLines++
          hunk.lines.push(line)
        }
      }
    }
    if (newline === -1) break
    start = newline + 1
  }
  closeHunk()
  return changes.map(change => ({ path: change.movePath ?? change.path, kind: change.kind, diff: change.hunks.join("") }))
}

export function unifiedDiffChanges(diff: string, fallbackPath: string | undefined, cwd: string | undefined): FileChange[] {
  const files: { oldPath?: string, newPath?: string, hunks: string[] }[] = []
  let current: (typeof files)[number] | undefined
  let hunk: string[] | undefined
  let oldLines = 0
  let newLines = 0
  const closeHunk = () => {
    if (current && hunk?.length) current.hunks.push(`${hunk.join("\n")}\n`)
    hunk = undefined
  }
  const headerPath = (value: string) => {
    const path = value.split("\t", 1)[0]!.trim()
    if (path.startsWith('"') && path.endsWith('"')) {
      const quoted = path.slice(1, -1).replace(/\\(["\\tnr])/g, (_, escaped: string) => escaped === "t" ? "\t" : escaped === "n" ? "\n" : escaped === "r" ? "\r" : escaped)
      return quoted.replace(/^[ab]\//, "")
    }
    return path.replace(/^[ab]\//, "")
  }
  let cursor = 0
  const length = diff.length
  const readLine = (): string | undefined => {
    if (cursor > length) return undefined
    const newline = diff.indexOf("\n", cursor)
    const end = newline === -1 ? length : newline
    const lineEnd = end > cursor && diff.charCodeAt(end - 1) === 13 ? end - 1 : end
    const line = diff.slice(cursor, lineEnd)
    cursor = newline === -1 ? length + 1 : newline + 1
    return line
  }
  for (let line = readLine(); line !== undefined; line = readLine()) {
    if (hunk && line.startsWith("\\ ")) {
      hunk.push(line)
      continue
    }
    if (hunk && (oldLines > 0 || newLines > 0) && line.length > 0 && isDiffLineCode(line.charCodeAt(0))) {
      const first = line.charCodeAt(0)
      if (first !== 43) oldLines--
      if (first !== 45) newLines--
      hunk.push(line)
      continue
    }
    if (line.startsWith("--- ")) {
      const saved = cursor
      const next = readLine()
      if (next?.startsWith("+++ ")) {
        closeHunk()
        current = { oldPath: headerPath(line.slice(4)), newPath: headerPath(next.slice(4)), hunks: [] }
        files.push(current)
        continue
      }
      cursor = saved
    }
    if (line.startsWith("@@ ")) {
      const range = unifiedDiffRangePattern.exec(line)
      if (range) {
        closeHunk()
        if (!current) {
          current = { hunks: [] }
          files.push(current)
        }
        hunk = [line]
        oldLines = Number(range[1] ?? 1)
        newLines = Number(range[2] ?? 1)
      }
    }
  }
  closeHunk()
  return files.map((file) => {
    const added = file.oldPath === "/dev/null" || (file.hunks[0] ?? "").startsWith("@@ -0,0 ")
    const deleted = file.newPath === "/dev/null"
    const path = (deleted ? file.oldPath : file.newPath ?? file.oldPath) ?? fallbackPath ?? ""
    return { path: relativePath(path, cwd), kind: added ? "add" : deleted ? "delete" : "update", diff: file.hunks.join("") }
  })
}

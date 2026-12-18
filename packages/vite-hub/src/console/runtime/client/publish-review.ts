import { consoleFieldLabel, consoleItemTitle, consoleOwn, consoleValueSummary } from "./schema-form"

import type { Node } from "comark"
import type { ConsoleSchemaField } from "./schema-form"

/** A run of words in a changed text: kept, removed from the published text, or added by the draft. */
export interface ConsoleReviewPart {
  kind: "added" | "removed" | "same"
  text: string
}

/** One change that publishing a document makes, shown as the editor shows the field and not as file lines. */
export type ConsoleReviewChange =
  | { kind: "text", label: string, parts: ConsoleReviewPart[] }
  | { kind: "value", label: string, before: string, after: string }
  | { kind: "media", label: string, before: string, after: string }
  | { kind: "items", label: string, removed: string[], added: string[] }

type Step<T> = { kind: ConsoleReviewPart["kind"], value: T }

function longestCommonDiff<T>(before: readonly T[], after: readonly T[]): Step<T>[] {
  let start = 0
  while (start < before.length && start < after.length && before[start] === after[start]) start++
  let end = 0
  while (end < before.length - start && end < after.length - start && before[before.length - 1 - end] === after[after.length - 1 - end]) end++
  const left = before.slice(start, before.length - end)
  const right = after.slice(start, after.length - end)
  const middle: Step<T>[] = []
  if (left.length * right.length > 4_000_000) {
    for (const value of left) middle.push({ kind: "removed", value })
    for (const value of right) middle.push({ kind: "added", value })
  }
  else {
    const width = right.length + 1
    const lengths = new Uint32Array((left.length + 1) * width)
    for (let row = left.length - 1; row >= 0; row--) {
      for (let column = right.length - 1; column >= 0; column--) {
        lengths[row * width + column] = left[row] === right[column]
          ? lengths[(row + 1) * width + column + 1]! + 1
          : Math.max(lengths[(row + 1) * width + column]!, lengths[row * width + column + 1]!)
      }
    }
    let row = 0
    let column = 0
    while (row < left.length || column < right.length) {
      if (row < left.length && column < right.length && left[row] === right[column]) {
        middle.push({ kind: "same", value: left[row]! })
        row++
        column++
      }
      else if (column === right.length || (row < left.length && lengths[(row + 1) * width + column]! >= lengths[row * width + column + 1]!)) middle.push({ kind: "removed", value: left[row++]! })
      else middle.push({ kind: "added", value: right[column++]! })
    }
  }
  return [
    ...before.slice(0, start).map(value => ({ kind: "same" as const, value })),
    ...middle,
    ...before.slice(before.length - end).map(value => ({ kind: "same" as const, value })),
  ]
}

const contextTokens = 20

/**
 * The words that changed between two texts, with about 10 unchanged words around each change. A longer unchanged run
 * becomes `…`, so a long body shows only what publishing changes. Words, spaces and punctuation compare as separate
 * tokens, and texts too long to compare come back as all removed, then all added.
 */
export function consoleReviewText(before: string, after: string): ConsoleReviewPart[] {
  const tokens = (text: string) => text.match(/\s+|[\p{L}\p{N}]+|[^\s\p{L}\p{N}]+/gu) ?? []
  const steps = longestCommonDiff(tokens(before), tokens(after))
  const parts: ConsoleReviewPart[] = []
  const push = (kind: ConsoleReviewPart["kind"], text: string) => {
    const last = parts.at(-1)
    if (last?.kind === kind) last.text += text
    else parts.push({ kind, text })
  }
  for (let index = 0; index < steps.length;) {
    const kind = steps[index]!.kind
    let next = index
    while (next < steps.length && steps[next]!.kind === kind) next++
    const run = steps.slice(index, next).map(step => step.value)
    const first = index === 0
    const last = next === steps.length
    if (kind !== "same" || run.length <= contextTokens * (first || last ? 1 : 2)) push(kind, run.join(""))
    else push("same", `${first ? "" : `${run.slice(0, contextTokens).join("").trimEnd()} `}…${last ? "" : ` ${run.slice(-contextTokens).join("").trimStart()}`}`)
    index = next
  }
  return parts
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

const same = (before: unknown, after: unknown) => JSON.stringify(before ?? null) === JSON.stringify(after ?? null)
const filled = (value: unknown): value is string => String(value) === value && value.trim() !== ""

function summary(field: ConsoleSchemaField, value: unknown): string {
  if (field.kind === "boolean") return value === true ? "On" : "Off"
  if (field.kind === "json") return value === undefined ? "" : JSON.stringify(value)
  return consoleValueSummary(field, value)
}

function itemChanges(label: string, item: ConsoleSchemaField | undefined, before: unknown[], after: unknown[]): ConsoleReviewChange {
  const title = (value: unknown) => {
    if (!item) return consoleValueSummary(undefined, value)
    const { detail, title } = consoleItemTitle(item, value)
    return detail ? `${title} · ${detail}` : title
  }
  const removed = before.filter(entry => !after.some(other => same(entry, other))).map(title)
  const added = after.filter(entry => !before.some(other => same(entry, other))).map(title)
  return removed.length || added.length ? { added, kind: "items", label, removed } : { after: "New order", before: "", kind: "value", label }
}

/**
 * What publishing changes in the fields of one document, in field order. A nested field is named by its path, such as
 * `Hero › Title`, and a list item by its title. `before` is the published document, or undefined for a new one.
 */
export function consoleReviewChanges(fields: readonly ConsoleSchemaField[], before: Record<string, unknown> | undefined, after: Record<string, unknown> | undefined, prefix = "", image?: string): ConsoleReviewChange[] {
  return fields.flatMap((field): ConsoleReviewChange[] => {
    const old = before && consoleOwn(before, field.name)
    const next = after && consoleOwn(after, field.name)
    if (same(old, next)) return []
    const label = `${prefix}${field.label}`
    if (field.kind === "blob") return [{ after: String(record(next)?.pathname ?? ""), before: String(record(old)?.pathname ?? ""), kind: "media", label }]
    if (field.name === image) return [{ after: filled(next) ? next : "", before: filled(old) ? old : "", kind: "media", label: prefix.replace(/ › $/, "") }]
    if (field.kind === "object" && field.fields) return consoleReviewChanges(field.fields, record(old), record(next), `${label} › `, field.image?.src)
    if (field.kind === "list" && field.item?.kind === "object" && field.item.fields && Array.isArray(old) && Array.isArray(next) && old.length === next.length) {
      const item = field.item
      return next.flatMap((entry, index) => consoleReviewChanges(item.fields!, record(old[index]), record(entry), `${label} › ${consoleItemTitle(item, entry).title} › `, item.image?.src))
    }
    if (field.kind === "list" || field.kind === "string-list" || field.kind === "enum-list" || field.kind === "reference-list") {
      return [itemChanges(label, field.item, Array.isArray(old) ? old : [], Array.isArray(next) ? next : [])]
    }
    if ((field.kind === "string" || field.kind === "text" || field.kind === "markdown") && filled(old) && filled(next)) return [{ kind: "text", label, parts: consoleReviewText(old, next) }]
    return [{ after: summary(field, next), before: old === undefined || old === null ? "" : summary(field, old), kind: "value", label }]
  })
}

export async function consoleReviewBody(body: string, components: readonly { name: string, label: string }[]): Promise<string> {
  const { parseMarkdown } = await import("comark")
  const labels = new Map(components.map(item => [item.name, item.label]))
  function describe(node: Node): string {
    if (typeof node === "string") return node
    const [tag, attrs, ...children] = node
    if (!tag) return ""
    const text = children.map(describe).join("")
    if (tag === "img") return [attrs.alt, attrs.src].filter(Boolean).join(" ")
    if (tag === "a") return text + " (" + attrs.href + ")"
    const label = labels.get(tag)
    if (!label) return /^(p|li|br|h[1-6])$/.test(tag) ? text.trimEnd() + "\n" : text
    const settings = Object.entries(attrs).map(([name, value]) => consoleFieldLabel(name.replace(/^:/, "")) + " " + String(value))
    return [label, ...settings, text.trim()].filter(Boolean).join("\n") + "\n"
  }
  return (await parseMarkdown(body, { autoUnwrap: false })).nodes.map(describe).join("").trim()
}

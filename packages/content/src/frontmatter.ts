/*
 * Edit stored Markdown frontmatter without rewriting untouched lines.
 * Only keep a line edit if the file parses back to the requested values and body.
 */
import { Document, isCollection, isMap, isNode, isScalar, Pair, parseDocument, YAMLMap } from "yaml"

import { parseDocumentFile, renderDocumentFile, validateFields, yamlOptions } from "./documents.ts"

import type { ContentFields } from "./documents.ts"

export function sameValue(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true
  if (left === null || right === null || typeof left !== "object" || typeof right !== "object") return false
  if (Array.isArray(left)) return Array.isArray(right) && left.length === right.length && left.every((value, index) => sameValue(value, right[index]))
  if (Array.isArray(right)) return false
  const entries = Object.entries(left)
  const others = new Map(Object.entries(right))
  return entries.length === others.size && entries.every(([key, value]) => others.has(key) && sameValue(value, others.get(key)))
}

interface StoredPair {
  pair: Pair
  start: number
  end: number
}

function storedPairs(source: string, map: YAMLMap): Map<string, StoredPair> | undefined {
  const pairs = new Map<string, StoredPair>()
  for (const pair of map.items) {
    if (!isScalar(pair.key) || !pair.key.range || !isNode(pair.value) || !pair.value.range) return
    const start = pair.key.range[0]
    if (start && source[start - 1] !== "\n") return
    const end = pair.value.range[2]
    pairs.set(String(pair.key.value), { pair, start, end: source[end - 1] === "\n" ? end : source.indexOf("\n", end) + 1 || source.length })
  }
  return pairs
}

function renderPair(document: Document, pair: Pair, value: unknown): string {
  const old = pair.value
  if (isScalar(old) && typeof old.value === "string" && typeof value === "string") old.value = value
  else {
    const node = document.createNode(value)
    if (isCollection(old) && isCollection(node)) node.flow = old.flow
    if (isScalar(old) || isCollection(old)) node.comment = old.comment
    pair.value = node
  }
  const key = isScalar(pair.key) ? Object.assign(pair.key.clone(), { commentBefore: undefined, spaceBefore: undefined }) : pair.key
  const map = new YAMLMap()
  map.items.push(new Pair(key, pair.value))
  return new Document(map).toString(yamlOptions)
}

/**
 * Render a Markdown file from `frontmatter` and `body` by editing the frontmatter of `previous`, the stored file. Only
 * the lines of keys whose value changed are written, so comments, quotes, and key order of the other lines keep their
 * bytes. A new key goes after the key before it in `frontmatter`. Without stored frontmatter to edit, the file renders
 * as new.
 */
export function editMarkdownFile(previous: string | undefined, frontmatter: Record<string, unknown>, body: string): string {
  const bom = previous?.startsWith("\uFEFF") ? "\uFEFF" : ""
  const file = previous?.slice(bom.length) ?? ""
  const match = /^---\n(?:---|([\s\S]*?)\n---)[ \t]*(\n|$)/.exec(file)
  if (!match) return renderDocumentFile(frontmatter, body)
  const parsed = parseDocumentFile(file)
  if ("issues" in parsed) return renderDocumentFile(frontmatter, body)
  if (sameValue(parsed.frontmatter, frontmatter) && parsed.body === body) return bom + file
  const keys = Object.keys(frontmatter)
  if (!match[1]?.trim() || !keys.length) return renderDocumentFile(frontmatter, body)
  const source = `${match[1]}\n`
  const document = parseDocument(source)
  const map = document.contents
  const stored = !document.errors.length && isMap(map) && !map.flow ? storedPairs(source, map) : undefined
  if (!stored?.size) return renderDocumentFile(frontmatter, body)
  const values = new Map(Object.entries(parsed.frontmatter))
  const edits: Array<{ start: number, end: number, text: string }> = []
  for (const [key, { start, end }] of stored) {
    if (!Object.hasOwn(frontmatter, key)) edits.push({ start, end, text: "" })
  }
  let at = Math.min(...[...stored.values()].map(pair => pair.start))
  for (const key of keys) {
    const found = stored.get(key)
    const value = frontmatter[key]
    if (!found) edits.push({ start: at, end: at, text: renderPair(document, document.createPair(key, null), value) })
    else {
      if (!sameValue(values.get(key), value)) edits.push({ start: found.start, end: found.end, text: renderPair(document, found.pair, value) })
      at = found.end
    }
  }
  const yaml = edits
    .map((edit, index) => ({ ...edit, index }))
    .sort((left, right) => right.start - left.start || right.end - left.end || right.index - left.index)
    .reduce((text, edit) => text.slice(0, edit.start) + edit.text + text.slice(edit.end), source)
  const close = match[0].slice(4 + source.length)
  const separator = /^\r?\n/.exec(file.slice(match[0].length))?.[0] ?? (/^\r?\n/.test(body) ? "\n" : "")
  const text = `${bom}---\n${yaml}${close}${!match[2] && body ? "\n" : ""}${separator}${body}`
  const edited = parseDocumentFile(text)
  if ("issues" in edited || !sameValue(edited.frontmatter, frontmatter) || edited.body !== body) return renderDocumentFile(frontmatter, body)
  return text
}

function sameFieldOutput(left: unknown, right: unknown): boolean {
  if (left instanceof Date && right instanceof Date) return left.getTime() === right.getTime()
  return Object.is(left, right)
}

/**
 * Keep the stored form of a field when both inputs validate to the same scalar or Date, such as a
 * `date: 2026-10-14` that a form sends back as an ISO string, so a save does not rewrite that line.
 */
export async function keepStoredValues(fields: ContentFields, previous: string | undefined, frontmatter: Record<string, unknown>): Promise<void> {
  const stored = previous === undefined ? undefined : parseDocumentFile(previous)
  if (!stored || !("frontmatter" in stored)) return
  const kept = new Map(Object.entries(stored.frontmatter))
  const current = new Map(Object.entries(frontmatter))
  await Promise.all(Object.entries(fields).map(async ([key, field]) => {
    const before = kept.get(key)
    const after = current.get(key)
    if (!kept.has(key) || !current.has(key) || sameValue(before, after)) return
    const old = await validateFields({ [key]: field }, { [key]: before })
    const next = await validateFields({ [key]: field }, { [key]: after })
    if ("data" in old && "data" in next && sameFieldOutput(old.data[key], next.data[key])) frontmatter[key] = before
  }))
}

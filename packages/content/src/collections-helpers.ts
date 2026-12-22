/*
 * Pure helper utilities for Content collections runtime: draft metadata reading,
 * route normalization, Markdown formatting for publish pull requests, and in-flight
 * promise coalescing. Holds no mutable runtime state.
 */
import { contentErrorDiagnostics } from "./error-diagnostics.ts"

import type { WorkspaceRevision, WorkspaceWriteInput } from "@vite-hub/workspace"
import type { ContentDerivedFrom } from "./collections-runtime.ts"

export function draftBases(revision: WorkspaceRevision | null | undefined): Record<string, string | null> | undefined {
  const content: unknown = revision?.metadata?.content
  const bases: unknown = content !== null && Object(content) === content ? Reflect.get(Object(content), "bases") : undefined
  if (bases === null || Object(bases) !== bases || Array.isArray(bases)) return
  const result: Record<string, string | null> = Object.create(null)
  for (const [path, digest] of Object.entries(Object(bases))) {
    if (digest !== null && String(digest) !== digest) return
    result[path] = digest
  }
  return result
}

export function draftSynced(revision: WorkspaceRevision | null | undefined): string | undefined {
  const content: unknown = revision?.metadata?.content
  const synced: unknown = content !== null && Object(content) === content ? Reflect.get(Object(content), "synced") : undefined
  return String(synced) === synced && synced ? synced : undefined
}

export function markdownCode(text: string): string {
  return `\`${text.replaceAll("`", "'")}\``
}

export function markdownFence(text: string): string {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map(match => match[0].length))
  const fence = "`".repeat(longest + 1)
  return `${fence}\n${text}\n${fence}`
}

export function pullRequestTitle(message: string): string {
  // eslint-disable-next-line no-control-regex
  const line = message.replace(/[\u0000-\u001F\u007F\s]+/g, " ").trim().replace(/[@#]/g, character => `${character}\u200B`)
  return line.length > 200 ? `${line.slice(0, 199)}…` : line || "Publish Content documents"
}

export function writeMetadata(metadata: Record<string, unknown> | undefined, content: Record<string, unknown>): Record<string, unknown> {
  if (metadata !== undefined && (metadata === null || Object(metadata) !== metadata || Array.isArray(metadata))) {
    throw contentErrorDiagnostics.CONTENT_REVISION_METADATA_INVALID()
  }
  return { ...metadata, content }
}

export function textOf(content: WorkspaceWriteInput["content"]): string | undefined {
  if (content === undefined) return
  if (typeof content === "string") return content
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(content)
  }
  catch {
    return undefined
  }
}

export function normalizeRoute(path: string): string {
  const raw = path.split(/[?#]/, 1)[0]!
  let decoded = raw
  try {
    decoded = decodeURIComponent(raw)
  }
  catch {
    // A path with a stray % stays as written.
  }
  return `/${decoded.replace(/^\/+|\/+$/g, "")}`
}

export function defaultRoute(id: string): string {
  const path = id === "index" ? "" : id.replace(/\/index$/, "")
  return `/${path.split("/").map(segment => encodeURIComponent(segment)).join("/")}`
}

export function singleFlight<T>(load: () => Promise<T>): () => Promise<T> {
  let pending: Promise<T> | undefined
  return () => {
    pending ??= load().finally(() => { pending = undefined })
    return pending
  }
}

export function coalesce<T>(inflight: Map<string, Promise<T>>, key: string, load: () => Promise<T>): Promise<T> {
  const existing = inflight.get(key)
  if (existing) return existing
  const promise = load().finally(() => {
    if (inflight.get(key) === promise) inflight.delete(key)
  })
  inflight.set(key, promise)
  return promise
}

const titleFieldNames = ["title", "name", "label", "heading"]

export function defaultTitleField(schema: Record<string, unknown>): string | undefined {
  const properties: unknown = schema.properties
  const isString = (field: string) => {
    const property: unknown = properties !== null && Object(properties) === properties ? Reflect.get(Object(properties), field) : undefined
    return property !== null && Object(property) === property && Reflect.get(Object(property), "type") === "string"
  }
  const required = Array.isArray(schema.required) ? schema.required.filter((field: unknown): field is string => String(field) === field) : []
  return titleFieldNames.find(isString) ?? required.find(isString)
}

export async function mapLimit<TItem, TResult>(items: readonly TItem[], limit: number, run: (item: TItem) => Promise<TResult>): Promise<TResult[]> {
  const results: TResult[] = Array.from({ length: items.length })
  let next = 0
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++
      results[index] = await run(items[index]!)
    }
  }))
  return results
}

export function derivedFromOf(fields: Record<string, unknown>): ContentDerivedFrom | undefined {
  const value: unknown = fields.derivedFrom
  if (value === null || Object(value) !== value) return
  const path: unknown = Reflect.get(Object(value), "path")
  const digest: unknown = Reflect.get(Object(value), "digest")
  return String(path) === path && path && String(digest) === digest && digest ? { path, digest } : undefined
}

/** The Content CLI moves published documents and only the Blob files that the operator allows. */
import { createHash } from "node:crypto"
import { readFile, writeFile } from "node:fs/promises"

import { isPlainRecord } from "@vite-hub/internal/object"
import { callOperationFromCli } from "@vite-hub/internal/operations"
import { isVitehubOwnedPath } from "@vite-hub/internal/owned-paths"
import { ViteHubError } from "@vite-hub/runtime"
import * as v from "valibot"

import { contentCliFailure } from "./cli.ts"
import { parseDocumentFile } from "./documents.ts"
import { sameValue } from "./frontmatter.ts"
import { contentWriteRequestBytes } from "./results.ts"

import type { CliOperationCall } from "@vite-hub/internal/operations"
import type { ContentCliFailure, ContentDevCall } from "./cli.ts"
import type { ContentDevPublishResult, ContentDevSchemaResult } from "./results.ts"

const name = v.pipe(v.string(), v.nonEmpty())
const snapshot = v.strictObject({
  documents: v.array(v.strictObject({ collection: name, id: name, text: v.string() })),
  revision: v.nullable(name),
})
const blobFile = v.pipe(v.strictObject({
  store: v.pipe(name, v.check(store => !store.includes(":"))), pathname: name, data: v.string(), size: v.number(), contentType: v.optional(name),
}), v.check(file => {
  const bytes = Buffer.from(file.data, "base64")
  return bytes.length === file.size && bytes.toString("base64") === file.data
}))
const payload = v.strictObject({ version: v.literal(1), content: snapshot, files: v.array(blobFile) })
const archive = v.strictObject({ payload, sha256: name })

type Document = v.InferOutput<typeof snapshot>["documents"][number]
type File = v.InferOutput<typeof blobFile>
type Location = Pick<File, "store" | "pathname">

interface TransferResult {
  action: "Exported" | "Checked" | "Proposed" | "Loaded"
  documents: number
  files: number
  revision?: string | null
  pullRequest?: ContentDevPublishResult["pullRequest"]
}

function invalid(message: string): never {
  throw new ViteHubError("CONTENT_INVALID", message)
}

function failed(failure: ContentCliFailure): never {
  throw Object.assign(new Error(failure.message), failure)
}

function checkRequest(input: unknown, name: string) {
  const envelopeBytes = 256
  if (Buffer.byteLength(JSON.stringify(input)) + envelopeBytes > contentWriteRequestBytes) invalid(`${name} exceeds the Content request limit. No files or documents were written.`)
}

function checksum(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex")
}

async function readArchive(file: string) {
  const text = await readFile(file, "utf8")
  let value: unknown
  try { value = JSON.parse(text) }
  catch { invalid("Invalid Content archive. Expected JSON.") }
  const result = v.safeParse(archive, value)
  if (!result.success || checksum(result.output.payload) !== result.output.sha256) invalid("Invalid Content archive or checksum. Export it again.")
  return result.output.payload
}

function key({ store, pathname }: Location): string {
  return `${store}:${pathname}`
}

function references(doc: Document, schema: ContentDevSchemaResult, media: string[]): Location[] {
  const parsed = parseDocumentFile(doc.text, schema.format)
  if (schema.locales || "issues" in parsed) invalid(`Cannot transfer ${doc.collection}/${doc.id} with this schema.`)
  if (!isPlainRecord(schema.schema.properties)) return []
  const files: Location[] = []
  for (const [field, property] of Object.entries(schema.schema.properties)) {
    const hint = isPlainRecord(property) && property["x-vitehub-blob"]
    const value = parsed.frontmatter[field]
    if (!isPlainRecord(hint) || value === undefined) continue
    if (!isPlainRecord(value) || typeof value.pathname !== "string" || typeof hint.store !== "string") invalid(`Invalid Blob reference in ${doc.collection}/${doc.id}.`)
    const location = { store: hint.store, pathname: value.pathname }
    const { pathname } = location
    if (isVitehubOwnedPath(pathname) || /^vitehub\//i.test(pathname) || /[%\\\p{Cc}]/u.test(pathname) || pathname.split("/").some(part => !part || part === "." || part === "..")) invalid("Unsafe Blob pathname in Content.")
    if (!media.some(rule => rule === key(location) || rule.endsWith("/") && key(location).startsWith(rule))) invalid(`Use --media to allow the referenced Blob file ${key(location)} or its folder.`)
    files.push(location)
  }
  return files
}

async function getBlob(target: CliOperationCall, location: Location) {
  const result = await callOperationFromCli(target, "blob.get", location)
  if (!result.ok) {
    if (result.failure.code === "BLOB_NOT_FOUND") return null
    failed(contentCliFailure(result.failure))
  }
  const parsed = v.safeParse(blobFile, result.output)
  if (!parsed.success || key(parsed.output) !== key(location)) invalid(`Invalid Blob response for ${key(location)}.`)
  return parsed.output
}

async function readSnapshot(target: CliOperationCall) {
  const response = await callOperationFromCli(target, "content.snapshot", {})
  if (!response.ok) failed(contentCliFailure(response.failure))
  const result = v.safeParse(snapshot, response.output)
  if (!result.success) invalid("Invalid Content snapshot.")
  return result.output
}

export async function transfer(action: "export" | "load", file: string, media: string[], yes: boolean, target: CliOperationCall, call: ContentDevCall): Promise<TransferResult> {
  const source = action === "load" ? await readArchive(file) : undefined
  const content = source?.content ?? await readSnapshot(target)
  const schemas = new Map<string, ContentDevSchemaResult>()
  const locations = new Map<string, Location>()
  const ids = new Set<string>()
  for (const doc of content.documents) {
    const id = JSON.stringify([doc.collection, doc.id])
    if (ids.has(id)) invalid(`Duplicate document ${doc.collection}/${doc.id}.`)
    ids.add(id)
    let schema = schemas.get(doc.collection)
    if (!schema) {
      const response = await call("schema", { collection: doc.collection })
      if (response.failure) failed(response.failure)
      schema = response.result
      schemas.set(doc.collection, schema)
    }
    for (const location of references(doc, schema, media)) locations.set(key(location), location)
  }
  if (!source) {
    const files: File[] = []
    for (const location of locations.values()) {
      const asset = await getBlob(target, location)
      if (!asset) invalid(`Missing Blob file ${key(location)}.`)
      files.push(asset)
    }
    const value = { version: 1, content, files }
    await writeFile(file, JSON.stringify({ payload: value, sha256: checksum(value) }), { flag: "wx", mode: 0o600 })
    return { action: "Exported", documents: content.documents.length, files: files.length, revision: content.revision }
  }

  const missing: File[] = []
  for (const asset of source.files) {
    const location = locations.get(key(asset))
    if (!location) invalid("Unexpected or invalid Blob file in Content archive.")
    locations.delete(key(asset))
    const current = await getBlob(target, location)
    if (!current) missing.push(asset)
    else if (checksum(current) !== checksum(asset)) invalid(`Conflicting Blob file ${key(asset)}.`)
  }
  if (locations.size) invalid("Missing referenced files in Content archive.")
  const { revision: ifHead } = await readSnapshot(target)
  const pending: Array<Document & { ifDigest: null, ifPublishedDigest: null }> = []
  const expect: Array<{ collection: string, id: string, digest: string }> = []
  for (const { collection, id, text } of content.documents) {
    const { result, failure } = await call("diff", { collection, id })
    if (failure) {
      if (failure.code !== "CONTENT_NOT_FOUND") failed(failure)
      const save = { collection, id, text, ifDigest: null, ifPublishedDigest: null }
      checkRequest(save, `${collection}/${id}`)
      pending.push(save)
      continue
    }
    const format = schemas.get(collection)!.format
    const matches = (stored: string) => stored === text || sameValue(parseDocumentFile(text, format), parseDocumentFile(stored, format))
    if (result.state === "published" && result.published && matches(result.published.text)) continue
    if (result.state !== "draft" || result.published || !result.draft || !matches(result.draft.text)) invalid(`Conflicting document ${collection}/${id}.`)
    expect.push({ collection, id, digest: result.draft.digest })
  }
  const documents = pending.length + expect.length
  const additions = pending.map(({ collection, id }) => ({ collection, id, digest: `sha256-${"0".repeat(64)}` }))
  checkRequest({ expect: [...expect, ...additions], ifHead }, "The list of documents to publish")
  if (!yes) return { action: "Checked", documents, files: missing.length }
  for (const asset of missing) {
    const { store, pathname, contentType, data } = asset
    const result = await callOperationFromCli(target, "blob.put", { store, pathname, contentType, data, overwrite: false })
    if (!result.ok) failed(contentCliFailure(result.failure))
    if (checksum(await getBlob(target, { store, pathname })) !== checksum(asset)) invalid(`Could not verify Blob file ${key(asset)}.`)
  }
  for (const doc of pending) {
    const { result, failure } = await call("save", doc)
    if (failure) failed(failure)
    expect.push({ collection: doc.collection, id: doc.id, digest: result.digest })
  }
  if (expect.length) {
    const { failure, result } = await call("publish", { expect, ifHead })
    if (failure) failed(failure)
    if (result.pullRequest) return { action: "Proposed", documents, files: missing.length, pullRequest: result.pullRequest }
  }
  return { action: "Loaded", documents, files: missing.length }
}

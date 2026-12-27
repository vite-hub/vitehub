import * as Y from "yjs"
import { isRecord } from "@vite-hub/internal/object"

export { readRealtimeStatus, realtimeDocumentLayout } from "./layout.ts"

import type { JSONContent } from "@tiptap/core"
import type { Schema } from "@tiptap/pm/model"
import { realtimeDocumentLayout } from "./layout.ts"
import type { RealtimeDocumentSnapshot, RealtimeDocumentStatus, RealtimeEditor, RealtimeFieldValue } from "./types.ts"

type DocumentEditorRuntime = {
  getSchema: typeof import("@tiptap/core").getSchema
  prosemirrorJSONToYXmlFragment: typeof import("@tiptap/y-tiptap").prosemirrorJSONToYXmlFragment
  updateYFragment: typeof import("@tiptap/y-tiptap").updateYFragment
  yXmlFragmentToProsemirrorJSON: typeof import("@tiptap/y-tiptap").yXmlFragmentToProsemirrorJSON
}

let documentEditorRuntime: Promise<DocumentEditorRuntime> | undefined

function loadDocumentEditorRuntime(): Promise<DocumentEditorRuntime> {
  documentEditorRuntime ??= Promise.all([
    import("@tiptap/core"),
    import("@tiptap/y-tiptap"),
  ]).then(([{ getSchema }, { prosemirrorJSONToYXmlFragment, updateYFragment, yXmlFragmentToProsemirrorJSON }]) => ({
    getSchema,
    prosemirrorJSONToYXmlFragment,
    updateYFragment,
    yXmlFragmentToProsemirrorJSON,
  }), (error: unknown) => {
    documentEditorRuntime = undefined
    throw error
  })
  return documentEditorRuntime
}

const schemas = new WeakMap<RealtimeEditor, Schema>()

function realtimeEditorSchema(editor: RealtimeEditor, getSchema: DocumentEditorRuntime["getSchema"]): Schema {
  let schema = schemas.get(editor)
  if (!schema) {
    schema = getSchema(editor.extensions())
    schemas.set(editor, schema)
  }
  return schema
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`
  if (isRecord(value)) {
    const record = value
    return `{${Object.keys(record).sort().map(key => `${JSON.stringify(key)}:${stableJson(record[key])}`).join(",")}}`
  }
  return JSON.stringify(value ?? null)
}

export function realtimeJsonEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true
  if (left === undefined && right === null) return true
  if (left === null && right === undefined) return true
  if (left === null || right === null || typeof left !== "object" || typeof right !== "object") return false
  if (Array.isArray(left)) {
    return Array.isArray(right) && left.length === right.length && left.every((value, index) => realtimeJsonEqual(value, right[index]))
  }
  if (Array.isArray(right)) return false
  if (!isRecord(left) || !isRecord(right)) return stableJson(left) === stableJson(right)
  const leftKeys = Object.keys(left)
  const rightKeys = Object.keys(right)
  if (leftKeys.length !== rightKeys.length) return false
  for (const key of leftKeys) {
    if (!Object.hasOwn(right, key) || !realtimeJsonEqual(left[key], right[key])) return false
  }
  return true
}

/** Writes fields into a document's field map, inserting, replacing, and deleting only what differs. */
export function writeRealtimeFields(map: Y.Map<unknown>, fields: Record<string, RealtimeFieldValue> | undefined): void {
  const next = fields ?? {}
  for (const key of map.keys()) {
    if (!Object.hasOwn(next, key)) map.delete(key)
  }
  for (const [key, value] of Object.entries(next)) {
    if (value === undefined) continue
    if (!map.has(key) || !realtimeJsonEqual(map.get(key), value)) map.set(key, structuredClone(value))
  }
}

/** Builds a new room document from a stored snapshot. Only use it for rooms no client holds yet. */
export async function createRealtimeYDoc(editor: RealtimeEditor, snapshot: RealtimeDocumentSnapshot): Promise<Y.Doc> {
  const [content, { getSchema, prosemirrorJSONToYXmlFragment }] = await Promise.all([
    editor.fromMarkdown(snapshot.body),
    loadDocumentEditorRuntime(),
  ])
  const document = new Y.Doc()
  try {
    document.transact(() => {
      prosemirrorJSONToYXmlFragment(realtimeEditorSchema(editor, getSchema), content, document.getXmlFragment(realtimeDocumentLayout.body))
      writeRealtimeFields(document.getMap(realtimeDocumentLayout.fields), snapshot.fields)
    })
    return document
  }
  catch (error) {
    document.destroy()
    throw error
  }
}

function readRealtimeFields(document: Y.Doc): Record<string, RealtimeFieldValue> {
  // SAFETY: Fields hold only JSON values: the server writes RealtimeFieldValue and Y.Map.toJSON() returns JSON.
  return document.getMap(realtimeDocumentLayout.fields).toJSON() as Record<string, RealtimeFieldValue>
}

function readRealtimeBody(editor: RealtimeEditor, document: Y.Doc, runtime: Pick<DocumentEditorRuntime, "getSchema" | "yXmlFragmentToProsemirrorJSON">): JSONContent {
  const content = runtime.yXmlFragmentToProsemirrorJSON(document.getXmlFragment(realtimeDocumentLayout.body))
  return { ...content, type: realtimeEditorSchema(editor, runtime.getSchema).topNodeType.name }
}

export async function readRealtimeYDoc(editor: RealtimeEditor, document: Y.Doc): Promise<Required<RealtimeDocumentSnapshot>> {
  const runtime = await loadDocumentEditorRuntime()
  const content = readRealtimeBody(editor, document, runtime)
  const fields = readRealtimeFields(document)
  return { body: await editor.toMarkdown(content), fields }
}

export interface CheckedRealtimeYDoc {
  readonly content: JSONContent
  readonly fields: Record<string, RealtimeFieldValue>
  readsBack(body: string): Promise<boolean>
}

/**
 * Reads, parses, and checks the body of `document` once so callers can serialize it and check codec read-back
 * without decoding the Yjs XML fragment or rebuilding the ProseMirror document again.
 */
export async function parseCheckedRealtimeYDoc(editor: RealtimeEditor, document: Y.Doc): Promise<CheckedRealtimeYDoc> {
  const runtime = await loadDocumentEditorRuntime()
  const schema = realtimeEditorSchema(editor, runtime.getSchema)
  const content = readRealtimeBody(editor, document, runtime)
  const node = schema.nodeFromJSON(content)
  node.check()
  const fields = readRealtimeFields(document)
  return {
    content,
    fields,
    async readsBack(body: string): Promise<boolean> {
      try {
        return node.eq(schema.nodeFromJSON(await editor.fromMarkdown(body)))
      }
      catch {
        return false
      }
    },
  }
}

/**
 * Throws when the body of `document` does not fit the editor schema, such as a node type the schema does not know.
 * A codec that builds an editor from such JSON writes an empty or partial document.
 */
export async function checkRealtimeBody(editor: RealtimeEditor, document: Y.Doc): Promise<void> {
  const runtime = await loadDocumentEditorRuntime()
  realtimeEditorSchema(editor, runtime.getSchema).nodeFromJSON(readRealtimeBody(editor, document, runtime)).check()
}

/** Whether `fromMarkdown(body)` gives back the body of `document`, where `body` is what `toMarkdown` wrote for it. */
export async function realtimeCodecReadsBack(editor: RealtimeEditor, document: Y.Doc, body: string): Promise<boolean> {
  const runtime = await loadDocumentEditorRuntime()
  const schema = realtimeEditorSchema(editor, runtime.getSchema)
  try {
    const written = schema.nodeFromJSON(readRealtimeBody(editor, document, runtime))
    return written.eq(schema.nodeFromJSON(await editor.fromMarkdown(body)))
  }
  catch {
    return false
  }
}

/** Adds the final newline that a codec dropped when the stored body ends with one. */
export function keepRealtimeFinalNewline(body: string, finalNewline: boolean): string {
  return finalNewline && !body.endsWith("\n") ? `${body}\n` : body
}

function sameBody(left: string, right: string): boolean {
  return left === right || keepRealtimeFinalNewline(left, true) === keepRealtimeFinalNewline(right, true)
}

/**
 * Returns the Yjs update that turns `base` into `target` as a structural diff. Applying it to a
 * room that has moved on since `base` keeps concurrent edits instead of duplicating content.
 */
export async function diffRealtimeYDoc(
  editor: RealtimeEditor,
  base: Y.Doc,
  target: RealtimeDocumentSnapshot,
  known?: Required<RealtimeDocumentSnapshot>,
): Promise<Uint8Array> {
  const [current, runtime] = await Promise.all([
    known ? Promise.resolve(known) : readRealtimeYDoc(editor, base),
    loadDocumentEditorRuntime(),
  ])
  const next = sameBody(target.body, current.body) ? undefined : await editor.fromMarkdown(target.body)
  const fieldsChanged = target.fields !== undefined && !realtimeJsonEqual(current.fields, target.fields)
  if (!next && !fieldsChanged) return new Uint8Array()
  const clone = new Y.Doc({ gc: false })
  try {
    Y.applyUpdate(clone, Y.encodeStateAsUpdate(base))
    const state = Y.encodeStateVector(clone)
    clone.transact(() => {
      if (next) {
        runtime.updateYFragment(clone, clone.getXmlFragment(realtimeDocumentLayout.body), realtimeEditorSchema(editor, runtime.getSchema).nodeFromJSON(next), {
          isOMark: new Map(),
          mapping: new Map(),
        })
      }
      if (fieldsChanged) writeRealtimeFields(clone.getMap(realtimeDocumentLayout.fields), target.fields)
    })
    return Y.encodeStateAsUpdate(clone, state)
  }
  finally {
    clone.destroy()
  }
}

export function writeRealtimeStatus(document: Y.Doc, status: Partial<RealtimeDocumentStatus>, origin: unknown): void {
  const map = document.getMap<unknown>(realtimeDocumentLayout.status)
  document.transact(() => {
    for (const [key, value] of Object.entries(status)) {
      if (value === undefined) continue
      const stored = value instanceof Date ? value.toISOString() : value
      if (!map.has(key) || !realtimeJsonEqual(map.get(key), stored)) map.set(key, stored === null ? null : structuredClone(stored))
    }
  }, origin)
}

/** Compact fingerprint used to reject client updates that touch the server-written status. */
export function realtimeStatusFingerprint(document: Y.Doc): string {
  return stableJson(document.getMap(realtimeDocumentLayout.status).toJSON())
}

/** Whether `document` already contains every insertion and deletion in `state`. */
export function containsRealtimeState(document: Y.Doc, state: Uint8Array): boolean {
  const { store } = document
  if (store.pendingStructs || store.pendingDs) {
    const candidate = new Y.Doc({ gc: false })
    try {
      Y.applyUpdate(candidate, Y.encodeStateAsUpdate(document))
      const before = Y.snapshot(candidate)
      Y.applyUpdate(candidate, state)
      if (candidate.store.pendingStructs || candidate.store.pendingDs) return false
      return Y.equalSnapshots(before, Y.snapshot(candidate))
    }
    finally {
      candidate.destroy()
    }
  }
  const { structs, ds } = Y.decodeUpdate(state)
  for (const struct of structs) {
    if (struct instanceof Y.Skip) continue
    if (struct.id.clock + struct.length > Y.getState(store, struct.id.client)) return false
  }
  for (const [client, list] of ds.clients) {
    const known = Y.getState(store, client)
    const clientStructs = store.clients.get(client)
    for (const { clock, len } of list) {
      if (len === 0) continue
      if (clock + len > known || !clientStructs) return false
      const stop = clock + len
      for (let index = Y.findIndexSS(clientStructs, clock); index < clientStructs.length; index++) {
        const current = clientStructs[index]!
        if (current.id.clock >= stop) break
        if (!current.deleted) return false
      }
    }
  }
  return true
}

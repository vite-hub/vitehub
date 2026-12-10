/* Checks collection files at one revision and reports only the documents the caller can read. */
import { contentCheckRules, frontmatterLine } from "./check.ts"
import { contentMissingReferences } from "./reference.ts"

import type { ContentCheckFinding, ContentCheckResult, ContentCheckRule } from "./check.ts"
import type { AnyContentCollection, ContentCollectionsRuntime, ContentRef } from "./collections-runtime.ts"
import type { ContentReferrer, ReferenceReadPolicy } from "./reference.ts"

/** A ref head, or one history revision, such as a commit SHA on the GitHub store. */
export type ContentCheckRead = { ref: ContentRef } | { revision: string }

function documentKey({ collection, id, locale }: Omit<ContentReferrer, "field">): string {
  return JSON.stringify([collection, id, locale])
}

/**
 * Validate every document of `collections` against its `fields`, and find `reference()` values whose target does not
 * exist. Each document that does not validate is an error. A missing target is a warning.
 */
export async function checkContentCollections(
  runtime: Pick<ContentCollectionsRuntime, "checkDocuments" | "head">,
  collections: readonly AnyContentCollection[],
  read: ContentCheckRead,
  canRead?: ReferenceReadPolicy,
): Promise<{ collections: ContentCheckResult["collections"], findings: ContentCheckFinding[] }> {
  const permissions = new Map<string, Promise<boolean>>()
  const readable: ReferenceReadPolicy | undefined = canRead && ((name, id) => {
    const key = JSON.stringify([name, id])
    const allowed = permissions.get(key) ?? canRead(name, id)
    permissions.set(key, allowed)
    return allowed
  })
  const visible = readable ? (await Promise.all(collections.map(async collection => await readable(collection.name) ? collection : undefined))).filter(collection => collection !== undefined) : collections
  const checked: ContentCheckResult["collections"] = []
  const findings: ContentCheckFinding[] = []
  if (!visible.length) return { collections: checked, findings }
  const ref = "ref" in read ? read.ref : null
  const revision = "ref" in read ? await runtime.head(read.ref) : read.revision
  const documents = new Map<string, { path: string, text: string }>()
  const add = (rule: ContentCheckRule, collection: string, document: { path: string, text: string }, field: string | undefined, message: string) => {
    findings.push({ source: collection, collection, path: document.path, url: null, line: field ? frontmatterLine(document.text, field) : null, rule, ...contentCheckRules[rule], message })
  }
  for (const collection of visible) {
    const found = revision === null ? [] : await runtime.checkDocuments(collection.name, revision, readable && (id => readable(collection.name, id)))
    checked.push({ collection: collection.name, ref, revision, documents: found.length })
    for (const document of found) {
      documents.set(documentKey({ collection: collection.name, ...document }), document)
      for (const issue of document.issues ?? []) {
        const field = [issue.field ?? "", ...issue.path].filter(part => part !== "").join(".")
        add("fields", collection.name, document, issue.field, field ? `${field}: ${issue.message}` : issue.message)
      }
    }
  }
  if (revision === null) return { collections: checked, findings }
  for (const missing of await contentMissingReferences(visible, { revision }, visible, readable)) {
    const document = documents.get(documentKey(missing))
    if (document) add("reference", missing.collection, document, missing.field, `${missing.field}: no ${missing.target.collection} document has the id ${JSON.stringify(missing.target.id)}. Create it, or change the reference.`)
  }
  return { collections: checked, findings }
}

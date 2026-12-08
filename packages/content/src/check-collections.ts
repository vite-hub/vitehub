import { contentCheckRules, frontmatterLine } from "./check.ts"
import { contentMissingReferences } from "./reference.ts"

import type { ContentCheckFinding, ContentCheckResult, ContentCheckRule } from "./check.ts"
import type { AnyContentCollection, ContentCollectionsRuntime, ContentRef } from "./collections-runtime.ts"

/** A ref head, or one history revision, such as a commit SHA on the GitHub store. */
export type ContentCheckRead = { ref: ContentRef } | { revision: string }

/**
 * Validate every document of `collections` against its `fields`, and find `reference()` values whose target does not
 * exist. Each document that does not validate is an error. A missing target is a warning.
 */
export async function checkContentCollections(
  runtime: Pick<ContentCollectionsRuntime, "checkDocuments" | "head">,
  collections: readonly AnyContentCollection[],
  read: ContentCheckRead,
): Promise<{ collections: ContentCheckResult["collections"], findings: ContentCheckFinding[] }> {
  const ref = "ref" in read ? read.ref : null
  const revision = "ref" in read ? await runtime.head(read.ref) : read.revision
  const findings: ContentCheckFinding[] = []
  const documents = new Map<string, { path: string, text: string }>()
  const add = (rule: ContentCheckRule, collection: string, document: { path: string, text: string }, field: string | undefined, message: string) => {
    findings.push({ source: collection, collection, path: document.path, url: null, line: field ? frontmatterLine(document.text, field) : null, rule, ...contentCheckRules[rule], message })
  }
  const checked: ContentCheckResult["collections"] = []
  for (const collection of collections) {
    const found = revision === null ? [] : await runtime.checkDocuments(collection.name, revision)
    checked.push({ collection: collection.name, ref, revision, documents: found.length })
    for (const document of found) {
      const key = `${collection.name}\0${document.id}`
      if (!documents.has(key)) documents.set(key, document)
      for (const issue of document.issues ?? []) {
        const field = [issue.field ?? "", ...issue.path].filter(part => part !== "").join(".")
        add("fields", collection.name, document, issue.field, field ? `${field}: ${issue.message}` : issue.message)
      }
    }
  }
  if (revision === null) return { collections: checked, findings }
  for (const missing of await contentMissingReferences(collections, { revision })) {
    add("reference", missing.collection, documents.get(`${missing.collection}\0${missing.id}`)!, missing.field, `${missing.field}: no ${missing.target.collection} document has the id ${JSON.stringify(missing.target.id)}. Create it, or change the reference.`)
  }
  return { collections: checked, findings }
}

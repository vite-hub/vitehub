import { ViteHubError } from "@vite-hub/runtime"

import { contentErrorDiagnostics } from "./error-diagnostics.ts"
import { withStatus } from "./operation-helpers.ts"

import type { ViteHubErrorDetails } from "@vite-hub/runtime"
import type { ContentRef } from "./collections-runtime.ts"

const contentRefs: ReadonlySet<string> = new Set<ContentRef>(["draft", "published"])

export function contentConflict(message: string, details: ViteHubErrorDetails): ViteHubError {
  const error = new ViteHubError("WORKSPACE_CONFLICT", message, { details })
  return Object.defineProperty(error, "status", { configurable: true, enumerable: false, value: 409, writable: true })
}

export function contentNotFound(collection: string, id: string): ViteHubError {
  const error = new ViteHubError("CONTENT_NOT_FOUND", `[vitehub] Content document ${JSON.stringify(`${collection}/${id}`)} does not exist.`, {
    details: { collection, id },
  })
  return withStatus(error, 404, `List the ids of the collection with \`vitehub content status ${collection}\`. On stores with trash, check \`trash()\` and use \`restore(id)\`. On GitHub, find a revision in \`revisions()\` and use \`restore(id, revision)\`.`)
}

export function conflictRef(error: unknown): unknown {
  const details: unknown = Reflect.get(Object(error), "details")
  return details !== null && Object(details) === details ? Reflect.get(Object(details), "ref") : undefined
}

export function assertRef(ref: unknown, fallback: ContentRef): ContentRef {
  if (ref === undefined) return fallback
  if (String(ref) !== ref || !contentRefs.has(ref)) {
    throw contentErrorDiagnostics.CONTENT_REF_INVALID({ ref })
  }
  // SAFETY: Membership in contentRefs proves the literal.
  return ref as ContentRef
}

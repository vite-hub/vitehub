import * as v from "valibot"

import { consoleDocumentActionNames } from "../../console/runtime/server/limits.ts"

import { actionResult, consoleOperationRequestBytes, defineConsoleOperation, legacyEvent, text } from "../../console/runtime/server/operations.ts"

import type { AnyOperation } from "@vite-hub/internal/operations"

const consoleDocumentReadActions: ReadonlySet<string> = new Set(["get", "list", "overview", "raw", "references", "resolve", "revisions", "search", "sessions"])

const documentsAction = defineConsoleOperation({
  description: "Run one document editor action of a Console section.",
  exclude: { mcp: "The input depends on the action. Use the `content.*` operations." },
  input: v.strictObject({ action: v.picklist(consoleDocumentActionNames), body: v.optional(v.unknown()), section: text, tenant: v.optional(text) }),
  kind: "write",
  http: { maxBytes: consoleOperationRequestBytes["documents.action"] },
  readOnlyWhen: ({ action, body }) => action === "session"
    ? typeof body === "object" && body !== null && "action" in body && (body.action === "report" || body.action === "release")
    : consoleDocumentReadActions.has(action),
  name: "documents.action",
  report: (_output, { action, section }) => `Ran the document editor action ${action} of the section ${section}.`,
  scope: ({ action, section }) => section === "content" && ["save", "remove", "rename", "restore", "session", "preview"].includes(action) ? "edit" : undefined,
  run: async ({ action, body, section, tenant }, ctx) => {
    const documents = await import("../../console/runtime/server/documents.ts")
    if (body === undefined) {
      const actions = await documents.loadConsoleDocumentActions(section)
      const user = await documents.consoleDocumentActionContext(ctx.app.access, tenant)
      return await documents.runConsoleDocumentAction(() => actions[action](body, user)) ?? null
    }
    const result = actionResult(await documents.default(legacyEvent("documents", "POST", { body, query: { action, section, tenant } }, ctx))) as { value: unknown }
    return result.value
  },
  section: input => input.section,
})

const documentsPreview = defineConsoleOperation({
  description: "Check that the caller may read a document, and return the app path of its page. The Console then signs a preview Site access token that opens the page with its draft.",
  exclude: { mcp: "It opens the app in a browser. Use the Console document editor." },
  input: v.strictObject({ collection: v.pipe(text, v.minLength(1)), id: v.pipe(text, v.minLength(1)), section: text }),
  kind: "read",
  name: "documents.preview",
  run: async ({ collection, id, section }, ctx) => (await import("../../console/runtime/server/documents.ts")).checkConsoleDocumentPreview(ctx.app, { collection, id, section }),
  section: input => input.section,
})

/** The Console operations of the document editor sections. The Console registers them only when a document editor section exists. */
export const documentConsoleOperations: readonly AnyOperation[] = [
  documentsAction,
  documentsPreview,
]

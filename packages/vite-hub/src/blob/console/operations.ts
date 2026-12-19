import * as v from "valibot"

import { loadConsoleMedia } from "../../console/runtime/server/blob.ts"

import { maximumConsoleMediaUploadFiles } from "../../console/runtime/server/limits.ts"
import { consoleOperationRequestBytes, defineConsoleOperation, optionalText, text } from "../../console/runtime/server/operations.ts"

import type { AnyOperation } from "@vite-hub/internal/operations"

const consoleMediaReadActions: ReadonlySet<string> = new Set(["get", "info", "list", "usage"])

const mediaAction = defineConsoleOperation({
  description: "Run one media library action of a Console section.",
  exclude: { mcp: "The input depends on the action. Use `media.upload`, or the Console media library." },
  input: v.strictObject({ action: text, body: v.optional(v.unknown()), section: text }),
  kind: "write",
  http: { maxBytes: consoleOperationRequestBytes["media.action"] },
  readOnlyWhen: ({ action }) => consoleMediaReadActions.has(action),
  name: "media.action",
  run: async ({ action, body, section }, ctx) => (await loadConsoleMedia()).runConsoleMediaAction(section, action, body, ctx.app.access),
  report: (_output, { action, section }) => `Ran the media library action ${action} of the section ${section}.`,
  section: input => input.section,
})

const mediaUpload = defineConsoleOperation({
  description: "Upload up to 20 files, given as base64, to the media library of a Console section. The app allows 32 MiB of file bytes. For MCP, the whole JSON-RPC request must fit in 2 MiB, including base64 and metadata, so file bytes must total less than 1.5 MiB. Each result has the file's pathname, public URL, size, and media record.",
  input: v.strictObject({
    files: v.pipe(v.array(v.strictObject({
      alt: optionalText,
      contentType: optionalText,
      data: text,
      filename: v.pipe(text, v.minLength(1), v.maxLength(255)),
    })), v.minLength(1), v.maxLength(maximumConsoleMediaUploadFiles)),
    folder: optionalText,
    section: text,
  }),
  kind: "write",
  http: { maxBytes: consoleOperationRequestBytes["media.upload"] },
  mcp: { catalog: true },
  name: "media.upload",
  run: async (input, ctx) => (await loadConsoleMedia()).uploadConsoleMedia(input, ctx.app.access),
  report: (_output, { files, section }) => `Uploaded ${files.length} ${files.length === 1 ? "file" : "files"} to the media library of the section ${section}.`,
  section: input => input.section,
})

const mediaCrop = defineConsoleOperation({
  description: "Replace the image of one crop of a file in the media library of a Console section. The file is given as base64.",
  exclude: { mcp: "A person cuts the image in the Console media library." },
  input: v.strictObject({
    contentType: optionalText,
    crop: text,
    data: text,
    filename: v.pipe(text, v.minLength(1), v.maxLength(255)),
    pathname: text,
    section: text,
  }),
  kind: "write",
  http: { maxBytes: consoleOperationRequestBytes["media.crop"] },
  name: "media.crop",
  run: async (input, ctx) => (await loadConsoleMedia()).replaceConsoleMediaCrop(input, ctx.app.access),
  report: (_output, { crop, pathname }) => `Replaced the crop ${crop} of ${pathname}.`,
  section: input => input.section,
})

/** The Console operations of the media library of a document editor section. The Console registers them only with Blob and a document editor. */
export const mediaConsoleOperations: readonly AnyOperation[] = [
  mediaAction,
  mediaCrop,
  mediaUpload,
]

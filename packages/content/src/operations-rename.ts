import { defineOperation } from "@vite-hub/internal/operations"
import * as v from "valibot"

import { contentRuntime, guard, invalid, leaseOption, metadata, optionalText, text, write } from "./operation-helpers.ts"

import type { ContentRenameOptions } from "./collections-types.ts"
import type { ContentDevRenameResult } from "./results.ts"

export const renameOperation = defineOperation({
  cli: { command: "rename", positional: ["collection", "id", "to"] },
  description: "Move one document and its translations to a new id on the draft, pinned to the draft digest that you read. The site keeps the old URL until the next publish. Fails when the new id exists, while a schedule for the old id is pending, or while someone else holds the edit lease.",
  input: v.strictObject({
    collection: text,
    id: text,
    ifDigest: text,
    lease: v.optional(v.literal("override")),
    message: optionalText,
    to: text,
  }),
  kind: "write",
  name: "content.rename",
  scope: () => "edit",
  run: async (input, context): Promise<ContentDevRenameResult> => write(context, async () => {
    const content = await contentRuntime()
    const access = guard(content, context)
    const collection = content.collection(input.collection)
    await access.allow("write", collection.name, input.id)
    await access.allow("write", collection.name, input.to)
    if (collection.kind !== "documents") throw invalid(`Content collection ${JSON.stringify(collection.name)} is a singleton, and a singleton has one fixed id.`, "Rename documents of a collection defined with documents().")
    const options: ContentRenameOptions = { ifDigest: input.ifDigest, metadata: metadata(context), ...leaseOption(input.lease, context) }
    if (input.message !== undefined) options.message = input.message
    const document = await collection.rename(input.id, input.to, options)
    return { collection: collection.name, digest: document.digest, from: input.id, id: document.id, path: document.path, revision: document.revision }
  }),
  section: "content",
})

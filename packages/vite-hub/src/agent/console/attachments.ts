import * as v from "valibot"
import { createMessage } from "@vite-hub/agent"
import { getConsoleBlob } from "../../console/runtime/server/blob.ts"
import { consoleHttpError } from "../../console/runtime/server/http-error.ts"
import { loadConsoleRuntimePart } from "../../console/runtime/server/runtime.ts"
import { findPendingConsoleAttachmentCleanup, consoleAttachmentPrefix as prefix, retryConsoleAttachmentCleanup, rollbackConsoleAttachments } from "./attachment-cleanup.ts"
import type { ImagePart } from "@vite-hub/agent"

const uploadSchema = v.object({ files: v.pipe(v.array(v.object({ url: v.string(), filename: v.optional(v.string(), "image") })), v.minLength(1), v.maxLength(10)) })
const attachmentIdsSchema = v.pipe(v.array(v.object({ id: v.pipe(v.string(), v.uuid()), name: v.pipe(v.string(), v.maxLength(255)) })), v.maxLength(10))

const maximumBytes = 10 * 1024 * 1024
export { consoleAttachmentRequestBytes } from "../../console/runtime/server/limits.ts"
const imageTypes = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"])

function error(statusCode: number, message: string): Error {
  return consoleHttpError(statusCode, new Error(message))
}

/** Roll back new objects if input reconstruction fails before the Agent owns them. */
export async function storeConsoleInputMessage(prompt: string, body: unknown): Promise<ReturnType<typeof createMessage>> {
  return withStoredConsoleAttachments(body, attachments => inputMessage(prompt, attachments, new Set(attachments.map(part => part.id))))
}

/** Keep rollback available until the Agent signals runtime handoff. */
export async function withConsoleInputMessage<T>(prompt: string, body: unknown, consume: (message: ReturnType<typeof createMessage>, handoff: () => void) => Promise<T>): Promise<T> {
  return withStoredConsoleAttachments(body, async (attachments, handoff) => consume(await inputMessage(prompt, attachments, new Set(attachments.map(part => part.id))), handoff))
}

async function withStoredConsoleAttachments<T>(body: unknown, consume: (attachments: ImagePart[], handoff: () => void) => Promise<T>): Promise<T> {
  const parsed = v.safeParse(uploadSchema, body)
  if (!parsed.success) throw error(400, "Provide between 1 and 10 image data URLs.")
  let totalBytes = 0
  const files = parsed.output.files.map(file => {
    const match = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/]*={0,2})$/.exec(file.url)
    if (!match || !imageTypes.has(match[1]!)) throw error(415, "Use a PNG, JPEG, WebP, or GIF image.")
    const bytes = Buffer.from(match[2]!, "base64")
    if (bytes.toString("base64") !== match[2]) throw error(400, "The image data is not valid base64.")
    totalBytes += bytes.length
    if (!bytes.length || totalBytes > maximumBytes) throw error(413, "Images must be non-empty and total at most 10 MiB.")
    return { bytes, mediaType: match[1]!, name: file.filename.slice(0, 255) }
  })
  await loadConsoleRuntimePart("blob")
  let storage: ReturnType<typeof getConsoleBlob>["storage"]
  try { storage = getConsoleBlob().storage }
  catch { throw error(503, "Configure ViteHub Blob storage to send and retain Console attachments.") }
  await retryConsoleAttachmentCleanup(storage)
  const paths: string[] = []
  const attachments: ImagePart[] = []
  let handedOff = false
  try {
    for (const file of files) {
      const id = crypto.randomUUID()
      const path = `${prefix}${id}`
      paths.push(path)
      const [failure, stored] = await storage.put(path, file.bytes, { contentType: file.mediaType })
      if (failure) throw failure
      if (!stored.url || !/^(https?:\/\/|\/(?!\/))/.test(stored.url)) throw error(503, "Configure Blob serving so Console attachments can be opened after reload.")
      attachments.push({ id, mediaType: file.mediaType, name: file.name, size: file.bytes.length, type: "image", url: stored.url })
    }
    return await consume(attachments, () => { handedOff = true })
  }
  catch (failure) {
    if (handedOff) throw failure
    const cleanupErrors = await rollbackConsoleAttachments(storage, paths)
    if (cleanupErrors.length) throw new AggregateError([failure, ...cleanupErrors], "Attachment upload failed and some uploaded objects could not be removed.")
    throw failure
  }
}

export async function consoleInputMessage(prompt: string, attachments: unknown): Promise<ReturnType<typeof createMessage>> {
  return inputMessage(prompt, attachments)
}

async function inputMessage(prompt: string, attachments: unknown, fresh = new Set<string | undefined>()): Promise<ReturnType<typeof createMessage>> {
  const parsed = v.safeParse(attachmentIdsSchema, attachments)
  if (!parsed.success) throw error(400, "Invalid attachment ID.")
  const unique = [...new Map(parsed.output.map(part => [part.id, part])).values()]
  await loadConsoleRuntimePart("blob")
  if (!unique.length) return createMessage({ role: "user", parts: prompt ? [{ type: "text" as const, text: prompt }] : [] })
  const storage = getConsoleBlob().storage
  const reusedIds: string[] = []
  for (const { id } of unique) {
    if (!fresh.has(id)) reusedIds.push(id)
  }
  if (reusedIds.length && await findPendingConsoleAttachmentCleanup(storage, reusedIds)) {
    throw error(404, "The stored image is pending deletion.")
  }
  const headOutcomes = await Promise.allSettled(unique.map(({ id }) => storage.head(`${prefix}${id}`)))
  let totalBytes = 0
  const parts: ImagePart[] = []
  for (let index = 0; index < unique.length; index++) {
    const { id, name } = unique[index]!
    const headOutcome = headOutcomes[index]!
    if (headOutcome.status === "rejected") throw headOutcome.reason
    const [headError, metadata] = headOutcome.value
    if (headError) throw headError
    if (!metadata || !metadata.contentType || !imageTypes.has(metadata.contentType)) throw error(404, "The stored image is unavailable.")
    totalBytes += metadata.size ?? maximumBytes + 1
    if (totalBytes > maximumBytes) throw error(413, "Combined images exceed 10 MiB.")
    parts.push({
      id, type: "image", mediaType: metadata.contentType, name, size: metadata.size, url: metadata.url,
      async fetchData() {
        const [readError, data] = await storage.get(`${prefix}${id}`)
        if (readError) throw readError
        if (!data) throw error(404, "The stored image is unavailable.")
        return data
      },
    })
  }
  return createMessage({ role: "user", parts: [...(prompt ? [{ type: "text" as const, text: prompt }] : []), ...parts] })
}

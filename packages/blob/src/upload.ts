import { createError } from "nitro/h3"

import { isPlainObject } from "@vite-hub/internal/object"

import { completeUploadEvent } from "./internal/fs-sign.ts"
import { emitBlobUpload } from "./internal/upload-event.ts"
import { ensureBlob, ensureBlobSize, ensureBlobType, ensureMaxBytes } from "./ensure.ts"
import { blobErrorDiagnostics } from "./error-diagnostics.ts"
import { eventRequest } from "./internal/event-request.ts"
import { getBlobRequestBodyLimit } from "./internal/host-limits.ts"
import { decodePathname, normalizeBlobPath } from "./internal/pathname.ts"
import { openUploadTicket, sealUploadTicket } from "./internal/upload-ticket.ts"

import type { Result } from "@vite-hub/runtime"

import type {
  BlobBeforeUploadFile,
  BlobDirectUploadStep,
  BlobErrorCode,
  BlobMultipartEvent,
  BlobMultipartHandlerOptions,
  BlobMultipartHandlerResult,
  BlobMultipartPart,
  BlobObject,
  BlobSignedRequest,
  BlobSize,
  BlobStorage,
  BlobUploadEvent,
  BlobUploadOptions,
} from "./types.ts"

type UploadStorage = Pick<BlobStorage, "delete" | "head" | "put" | "sign">
type MultipartStorage = Pick<BlobStorage, "createMultipartUpload" | "delete" | "head" | "resumeMultipartUpload">

const multipartMethods = {
  abort: "DELETE",
  complete: "POST",
  create: "POST",
  upload: "PUT",
} as const

type MultipartAction = keyof typeof multipartMethods

function badRequest(message: string): Error {
  return createError({ statusCode: 400, message })
}

function isMultipartAction(value: string | undefined): value is MultipartAction {
  return value !== undefined && Object.hasOwn(multipartMethods, value)
}

function uploadedFileName(fileName: string): string {
  const name = fileName.split(/[\\/]/).pop() || "file"
  const safeName = name.replace(/%(?=[\da-f]{2})/gi, "_")
  if (safeName === name) return encodeURIComponent(name)
  const extension = safeName.lastIndexOf(".")
  const split = extension > 0 ? extension : safeName.length
  return encodeURIComponent(`${safeName.slice(0, split)}-${globalThis.crypto.randomUUID()}${safeName.slice(split)}`)
}

function payloadTooLarge(bytes: number, limit: number): Error {
  return createError({
    statusCode: 413,
    statusMessage: "FUNCTION_PAYLOAD_TOO_LARGE",
    message: `The request body is ${bytes} bytes. A Vercel Function accepts at most ${limit} bytes, and Vercel answers 413 FUNCTION_PAYLOAD_TOO_LARGE. Keep each upload under the limit, for example with \`ensure.maxSize\`.`,
  })
}

const formFramingBytes = 64 * 1024

function declaredLength(request: Request): number | undefined {
  const value = request.headers.get("content-length")
  if (value === null || !/^\d+$/.test(value.trim())) return undefined
  return Number(value)
}

function rejectDeclaredLength(request: Request, limit: number | undefined): void {
  const declared = declaredLength(request)
  if (limit === undefined || declared === undefined || declared <= limit) return
  throw createError({
    statusCode: 413,
    message: `The request body is ${declared} bytes, which is more than the ${limit} bytes that \`ensure.maxSize\` allows.`,
  })
}

async function readBody(request: Request): Promise<Request> {
  const limit = getBlobRequestBodyLimit()
  if (limit === undefined) return request
  const declared = declaredLength(request)
  if (declared !== undefined && declared > limit) throw payloadTooLarge(declared, limit)
  if (!request.body) return request
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > limit) throw payloadTooLarge(size, limit)
      chunks.push(value)
    }
  }
  finally {
    reader.releaseLock()
  }
  return new Request(request.url, { body: concatBytes(chunks, size), headers: request.headers, method: request.method })
}

const maxPartHeaderBytes = 16 * 1024
const multipartBoundary = /;\s*boundary=(?:"([^"]+)"|([^\s;]+))/i

function isFilePart(headers: string, formKey: string): boolean {
  const disposition = /^content-disposition:(.*)$/im.exec(headers)?.[1]
  if (!disposition) return false
  const name = /;\s*name="([^"]*)"/i.exec(disposition)?.[1] ?? /;\s*name=([^\s;"]+)/i.exec(disposition)?.[1]
  return name === formKey && /;\s*filename\*?=/i.test(disposition)
}

async function readFilesUpTo(request: Request, formKey: string, maxFiles: number): Promise<Request> {
  const match = multipartBoundary.exec(request.headers.get("content-type") ?? "")
  if (!match || !request.body) return await readBody(request)
  const limit = getBlobRequestBodyLimit()
  const declared = declaredLength(request)
  if (limit !== undefined && declared !== undefined && declared > limit) throw payloadTooLarge(declared, limit)
  const delimiter = `\r\n--${match[1] ?? match[2]}`
  const fieldName = String.fromCharCode(...new TextEncoder().encode(formKey))
  const decoder = new TextDecoder("latin1")
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  let files = 0
  let state: "body" | "done" | "headers" = "body"
  let pending = "\r\n"
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      chunks.push(value)
      size += value.byteLength
      if (limit !== undefined && size > limit) throw payloadTooLarge(size, limit)
      if (state === "done") continue
      pending += decoder.decode(value, { stream: true })
      for (;;) {
        if (state === "body") {
          const at = pending.indexOf(delimiter)
          if (at === -1) {
            pending = pending.slice(Math.max(0, pending.length - delimiter.length + 1))
            break
          }
          pending = pending.slice(at + delimiter.length)
          state = "headers"
        }
        if (pending.length < 2) break
        if (pending.startsWith("--")) {
          state = "done"
          break
        }
        const end = pending.indexOf("\r\n\r\n")
        if (end === -1) {
          if (pending.length > maxPartHeaderBytes) throw badRequest("Expected a multipart/form-data request body.")
          break
        }
        if (isFilePart(pending.slice(0, end), fieldName) && ++files > maxFiles) throw tooManyFiles(formKey, maxFiles)
        pending = pending.slice(end + 4)
        state = "body"
      }
    }
  }
  finally {
    reader.releaseLock()
  }
  return new Request(request.url, { body: concatBytes(chunks, size), headers: request.headers, method: request.method })
}

function concatBytes(chunks: Uint8Array[], size: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes
}

function tooManyFiles(formKey: string, maxFiles: number): Error {
  return badRequest(maxFiles === 1 ? `Form field "${formKey}" accepts one file.` : `Form field "${formKey}" accepts at most ${maxFiles} files.`)
}

async function readForm(input: Request, formKey: string, maxFiles: number | undefined): Promise<FormData> {
  const request = maxFiles === undefined ? await readBody(input) : await readFilesUpTo(input, formKey, maxFiles)
  try {
    return await request.formData()
  }
  catch {
    throw badRequest("Expected a multipart/form-data request body.")
  }
}

async function readJson(request: Request): Promise<Record<string, unknown>> {
  const text = await request.text()
  if (!text) return {}
  let value: unknown
  try {
    value = JSON.parse(text)
  }
  catch {
    throw badRequest("Expected a JSON object request body.")
  }
  if (!isPlainObject(value)) throw badRequest("Expected a JSON object request body.")
  return value
}

export function validateMultipartParts(parts: BlobMultipartPart[]): void {
  if (!parts.length) throw badRequest("`parts` must be a non-empty array.")
  const partNumbers = new Set<number>()
  for (const part of parts) {
    if (typeof part.etag !== "string" || !Number.isInteger(part.partNumber) || part.partNumber < 1 || part.partNumber > 10_000) {
      throw badRequest("Each part needs a string `etag` and an integer `partNumber`.")
    }
    if (partNumbers.has(part.partNumber)) throw badRequest(`Multipart part number ${part.partNumber} was provided more than once.`)
    partNumbers.add(part.partNumber)
  }
}

function readParts(value: unknown): BlobMultipartPart[] {
  if (!Array.isArray(value) || !value.length) throw badRequest("`parts` must be a non-empty array.")
  const parts = value.map((part: unknown) => {
    if (!isPlainObject(part) || typeof part.etag !== "string" || typeof part.partNumber !== "number" || !Number.isInteger(part.partNumber) || part.partNumber < 1 || part.partNumber > 10_000) {
      throw badRequest("Each part needs a string `etag` and an integer `partNumber`.")
    }
    return { etag: part.etag, partNumber: part.partNumber as number }
  })
  validateMultipartParts(parts)
  return parts
}

function requireQuery(url: URL, name: string): string {
  const value = url.searchParams.get(name)
  if (!value) throw badRequest(`Missing \`${name}\` query parameter.`)
  return value
}

const directSignExpiresIn = 10 * 60
const directTicketExpiresIn = 24 * 60 * 60

function isJsonRequest(request: Request): boolean {
  return /^application\/(?:[\w.+-]+\+)?json\b/i.test(request.headers.get("content-type") ?? "")
}

async function beforeUpload(options: BlobUploadOptions, file: BlobBeforeUploadFile, fallback: string): Promise<string> {
  const result = await options.onBeforeUpload?.(file)
  return result?.pathname ?? fallback
}

/**
 * Store the files of a `multipart/form-data` request with `put()`. With `direct: true`, also answer the JSON `sign`
 * and `complete` steps of a direct upload. Request errors throw H3 400 errors.
 */
export async function handleBlobUpload(
  storage: UploadStorage,
  event: BlobUploadEvent,
  options: BlobUploadOptions = {},
  store = "default",
): Promise<Result<BlobObject[] | BlobDirectUploadStep, BlobErrorCode>> {
  const request = eventRequest(event)
  if (isJsonRequest(request)) {
    if (!options.direct) {
      throw badRequest("This upload route accepts a multipart/form-data request. Pass `direct: true` to `blob.handleUpload()` to accept direct uploads.")
    }
    return handleDirectUploadStep(storage, request, options, store)
  }
  const formKey = options.formKey ?? "files"
  const maxFiles = options.multiple === false ? 1 : options.maxFiles
  if (maxFiles !== undefined && (!Number.isInteger(maxFiles) || maxFiles < 1)) throw blobErrorDiagnostics.BLOB_UPLOAD_MAX_FILES_INVALID({ maxFiles })
  if (options.ensure && maxFiles !== undefined) {
    const maxBytes = ensureMaxBytes(options.ensure)
    rejectDeclaredLength(request, maxBytes === undefined ? undefined : maxFiles * (maxBytes + formFramingBytes))
  }
  const form = await readForm(request, formKey, maxFiles)
  const files = form.getAll(formKey).filter((value): value is File => value instanceof File)
  if (!files.length) throw badRequest(`No files in form field "${formKey}".`)
  if (maxFiles !== undefined && files.length > maxFiles) throw tooManyFiles(formKey, maxFiles)
  if (options.ensure) {
    for (const file of files) ensureBlob(file, options.ensure)
  }
  const pathnames: string[] = []
  for (const file of files) {
    const name = uploadedFileName(file.name)
    pathnames.push(options.onBeforeUpload
      ? await beforeUpload(options, { contentType: file.type, pathname: decodePathname(name), request, size: file.size }, name)
      : name)
  }

  const objects: BlobObject[] = []
  for (const [index, file] of files.entries()) {
    const [error, object] = await storage.put(pathnames[index]!, file, options.put)
    if (error) return [error, undefined]
    await options.onCompleted?.(object, request)
    objects.push(object)
  }
  return [undefined, objects]
}

/** `handleUpload()` with its overloads. `storage` returns the handle, so a handle can pass itself while it is built. */
export function createUploadHandler(storage: () => UploadStorage, store: string): BlobStorage["handleUpload"] {
  function handleUpload(event: BlobUploadEvent, options?: BlobUploadOptions & { direct?: false }): Promise<Result<BlobObject[], BlobErrorCode>>
  function handleUpload(event: BlobUploadEvent, options: BlobUploadOptions & { direct: true }): Promise<Result<BlobObject[] | BlobDirectUploadStep, BlobErrorCode>>
  function handleUpload(event: BlobUploadEvent, options: BlobUploadOptions): Promise<Result<BlobObject[] | BlobDirectUploadStep, BlobErrorCode>>
  function handleUpload(event: BlobUploadEvent, options: BlobUploadOptions = {}): Promise<Result<BlobObject[] | BlobDirectUploadStep, BlobErrorCode>> {
    return handleBlobUpload(storage(), event, options, store)
  }
  return handleUpload
}

async function handleDirectUploadStep(
  storage: UploadStorage,
  request: Request,
  options: BlobUploadOptions,
  store: string,
): Promise<Result<BlobObject[] | BlobDirectUploadStep, BlobErrorCode>> {
  const body = await readJson(request)
  if (body.action === "sign") return signDirectUpload(storage, request, body, options, store)
  if (body.action === "complete") return completeDirectUpload(storage, request, body, options, store)
  throw badRequest("A direct upload request needs `action`: \"sign\" or \"complete\".")
}

async function signDirectUpload(
  storage: UploadStorage,
  request: Request,
  body: Record<string, unknown>,
  options: BlobUploadOptions,
  store: string,
): Promise<Result<BlobDirectUploadStep, BlobErrorCode>> {
  const { contentType: declaredType, name, size } = body
  if (typeof name !== "string" || typeof declaredType !== "string" || typeof size !== "number" || !Number.isSafeInteger(size) || size < 0) {
    throw badRequest("The `sign` step needs the file `name`, its `contentType`, and its `size` in bytes.")
  }
  const uploadPut = options.put ?? {}
  const { cacheControl, contentLength, metadata, ...put } = uploadPut
  if (("access" in uploadPut && uploadPut.access !== undefined) || cacheControl !== undefined || contentLength !== undefined || (metadata && Object.keys(metadata).length)) {
    throw blobErrorDiagnostics.BLOB_DIRECT_UPLOAD_OPTION_INVALID({ message: "A direct upload cannot set `put.access`, `put.cacheControl`, `put.contentLength`, or `put.metadata`." })
  }
  if (options.ensure) {
    ensureBlobType(declaredType, options.ensure)
    ensureBlobSize(size, options.ensure)
  }
  const fileName = decodePathname(uploadedFileName(name))
  const chosen = await beforeUpload(options, { contentType: declaredType, pathname: fileName, request, size }, fileName)
  const pathname = normalizeBlobPath(decodePathname(chosen), put)
  const contentType = put.contentType || declaredType || "application/octet-stream"

  const signed = await signDirectPut(storage, pathname, contentType, options.ensure?.maxSize)
  if (!signed) return [undefined, { action: "form" }]
  const [signError, signedRequest] = signed
  if (signError) return [signError, undefined]
  const ticket = await sealUploadTicket({
    contentType,
    expires: Math.floor(Date.now() / 1000) + directTicketExpiresIn,
    pathname,
    route: new URL(request.url).pathname,
    store,
  })
  return [undefined, { action: "sign", pathname, request: signedRequest, ticket }]
}

function cannotSign(result: Result<BlobSignedRequest, BlobErrorCode>): boolean {
  return result[0]?.code === "BLOB_OPERATION_UNSUPPORTED"
}

async function signDirectPut(
  storage: UploadStorage,
  pathname: string,
  contentType: string,
  maxSize: BlobSize | undefined,
): Promise<Result<BlobSignedRequest, BlobErrorCode> | undefined> {
  const sign = (bindSize: boolean) => {
    const options = {
      [completeUploadEvent]: true,
      contentType,
      expiresIn: directSignExpiresIn,
      method: "PUT" as const,
      ...(bindSize && maxSize ? { maxSize } : {}),
    }
    return storage.sign(pathname, options)
  }
  let result = await sign(true)
  if (maxSize && cannotSign(result)) result = await sign(false)
  return cannotSign(result) ? undefined : result
}

async function completeDirectUpload(
  storage: UploadStorage,
  request: Request,
  body: Record<string, unknown>,
  options: BlobUploadOptions,
  store: string,
): Promise<Result<BlobObject[], BlobErrorCode>> {
  const ticket = typeof body.ticket === "string" ? await openUploadTicket(body.ticket) : undefined
  if (ticket === "expired") throw createError({ statusCode: 403, message: "The direct upload ticket expired. Start the upload again with a new `sign` step." })
  if (!ticket || ticket.store !== store || ticket.route !== new URL(request.url).pathname) {
    throw createError({ statusCode: 403, message: "The `complete` step needs the `ticket` that the `sign` step of this route returned, unchanged." })
  }
  const [headError, object] = await storage.head(ticket.pathname)
  if (headError) return [headError, undefined]
  if (!object) {
    throw badRequest(`The file "${ticket.pathname}" is not in the store. Send the signed PUT request before the \`complete\` step.`)
  }
  if (options.ensure) {
    try {
      ensureBlobType(object.contentType ?? "", options.ensure)
      if (object.size !== undefined) ensureBlobSize(object.size, options.ensure)
    }
    catch (error) {
      const [deleteError] = await storage.delete(ticket.pathname)
      if (deleteError) return [deleteError, undefined]
      throw error
    }
  }
  await emitBlobUpload(store, object)
  await options.onCompleted?.(object, request)
  return [undefined, [object]]
}

/**
 * Serve one multipart client request. The route must provide `action` and `pathname` params,
 * for example `server/api/files/multipart/[action]/[...pathname].ts`.
 */
export async function handleBlobMultipartUpload(
  storage: MultipartStorage,
  event: BlobMultipartEvent,
  options: BlobMultipartHandlerOptions = {},
  store = "default",
): Promise<Result<BlobMultipartHandlerResult, BlobErrorCode>> {
  const { action, pathname } = event.context.params ?? {}
  if (!isMultipartAction(action)) {
    throw badRequest(`Unknown multipart action "${action ?? ""}". Expected create, upload, complete, or abort.`)
  }
  if (!pathname) throw badRequest("Missing `pathname` route param.")
  const request = eventRequest(event)
  if (request.method !== multipartMethods[action]) {
    throw createError({ statusCode: 405, message: `The ${action} action requires ${multipartMethods[action]}.` })
  }
  const ensure = options.ensure
  const maxBytes = ensure ? ensureMaxBytes(ensure) : undefined

  if (action === "create") {
    const body = await readJson(request)
    const contentType = options.create?.contentType ?? (typeof body.contentType === "string" ? body.contentType : undefined)
    if (ensure) {
      ensureBlobType(contentType ?? "", ensure)
      if (typeof body.size === "number") ensureBlobSize(body.size, ensure)
    }
    const [error, upload] = await storage.createMultipartUpload(pathname, { ...options.create, contentType })
    if (error) return [error, undefined]
    return [undefined, { action, pathname: upload.pathname, uploadId: upload.uploadId }]
  }

  const url = new URL(request.url)
  const uploadId = requireQuery(url, "uploadId")
  if (action === "upload") rejectDeclaredLength(request, maxBytes)
  const partBody = action === "upload" ? await (await readBody(request)).arrayBuffer() : new ArrayBuffer(0)
  if (ensure) ensureBlobSize(partBody.byteLength, ensure)
  let completionParts: BlobMultipartPart[] | undefined
  let completionBody: Record<string, unknown> | undefined
  if (action === "complete") {
    completionBody = await readJson(request)
    if (Object.hasOwn(completionBody, "parts")) completionParts = readParts(completionBody.parts)
  }
  const [resumeError, upload] = await storage.resumeMultipartUpload(pathname, uploadId)
  if (resumeError) return [resumeError, undefined]

  if (action === "upload") {
    const partNumber = Number(requireQuery(url, "partNumber"))
    if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > 10_000) throw badRequest("`partNumber` must be an integer from 1 to 10000.")
    const [error, part] = await upload.uploadPart(partNumber, partBody)
    return error ? [error, undefined] : [undefined, { action, part }]
  }
  if (action === "complete") {
    const [error, object] = await upload.complete(completionParts ?? readParts(completionBody?.parts), { events: false })
    if (error) return [error, undefined]
    let stored = object
    if (ensure) {
      if ((maxBytes !== undefined && stored.size === undefined) || (ensure.types?.length && !stored.contentType)) {
        const [headError, metadata] = await storage.head(object.pathname)
        if (headError) return [headError, undefined]
        if (metadata) stored = metadata
      }
      try {
        ensureBlobType(stored.contentType ?? "", ensure)
        if (stored.size !== undefined) ensureBlobSize(stored.size, ensure)
      }
      catch (error) {
        const [deleteError] = await storage.delete(object.pathname)
        if (deleteError) return [deleteError, undefined]
        throw error
      }
    }
    await emitBlobUpload(store, stored)
    return [undefined, { action, object }]
  }
  const [error] = await upload.abort()
  return error ? [error, undefined] : [undefined, { action }]
}

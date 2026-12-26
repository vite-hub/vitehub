/**
 * Text of a Gmail API message body.
 *
 * Message bodies are untrusted and can be 25 MB. The body text is the same as the text of the full body, capped at
 * the body limit, but the work does not grow with the body:
 * - Every expression on body text takes linear time, for malformed HTML too.
 * - `bodyText` decodes a prefix of the body and reads more only when the prefix gives fewer characters than the limit.
 *   For a prefix, `htmlToText` stops before a block, a tag, or an entity that the prefix does not complete, so the
 *   text of a prefix is always a prefix of the text of the full body.
 */
import { decodeText } from "@vite-hub/internal/windows-1252"

export interface GmailApiPart {
  body?: { attachmentId?: string, data?: string, size?: number }
  filename?: string
  headers?: { name: string, value: string }[]
  mimeType?: string
  parts?: GmailApiPart[]
}

type Base64DecoderFn = (data: string, options?: { alphabet?: "base64" | "base64url" }) => Uint8Array<ArrayBuffer>

function nativeBase64Decoder(): Base64DecoderFn | undefined {
  const candidate: unknown = Reflect.get(Uint8Array, "fromBase64")
  // SAFETY: Feature-detected Uint8Array.fromBase64 accepts the alphabet option and returns Uint8Array<ArrayBuffer>.
  return typeof candidate === "function" ? (candidate as Base64DecoderFn) : undefined
}

const utf8Decoder = new TextDecoder()

export function decodeBase64UrlBytes(data: string): Uint8Array<ArrayBuffer> {
  if (!data) return new Uint8Array(0)
  const nativeFromBase64 = nativeBase64Decoder()
  if (nativeFromBase64) {
    if (!data.includes("+") && !data.includes("/")) {
      return nativeFromBase64.call(Uint8Array, data, { alphabet: "base64url" })
    }
    const standard = data.includes("-") || data.includes("_")
      ? data.replaceAll("-", "+").replaceAll("_", "/")
      : data
    return nativeFromBase64.call(Uint8Array, standard, { alphabet: "base64" })
  }
  const base64 = data.includes("-") || data.includes("_")
    ? data.replaceAll("-", "+").replaceAll("_", "/")
    : data
  const remainder = base64.length % 4
  const padded = remainder === 0 ? base64 : base64.padEnd(base64.length + (4 - remainder), "=")
  const binary = atob(padded)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
  return bytes
}

export function decodeBase64Url(data: string): string {
  return utf8Decoder.decode(decodeBase64UrlBytes(data))
}

const attachmentDisposition = /^\s*attachment(?:\s*;|\s*$)/i

export function isAttachmentPart(part: GmailApiPart): boolean {
  if (part.filename) return true
  const headers = part.headers
  if (!headers) return false
  for (let index = 0; index < headers.length; index++) {
    const header = headers[index]!
    if (header.name.toLowerCase() === "content-disposition") {
      return attachmentDisposition.test(header.value)
    }
  }
  return false
}

export function flattenParts(part: GmailApiPart | undefined, excludeAttachments = false, parts: GmailApiPart[] = []): GmailApiPart[] {
  if (!part) return parts
  if (excludeAttachments && isAttachmentPart(part)) return parts
  parts.push(part)
  for (const child of part.parts || []) flattenParts(child, excludeAttachments, parts)
  return parts
}

const htmlEntities: ReadonlyMap<string, string> = new Map([["amp", "&"], ["gt", ">"], ["lt", "<"], ["nbsp", " "], ["quot", "\""], ["#39", "'"]])
const htmlBlockOpen = /<(?:style|script|head)(?=[\s/>])/gi
const htmlBlockClosers: ReadonlyMap<string, RegExp> = new Map([
  ["head", /<\/head>/gi],
  ["script", /<\/script>/gi],
  ["style", /<\/style>/gi],
])

function stripHtmlBlocks(html: string, partial: boolean): string {
  htmlBlockOpen.lastIndex = 0
  let unclosedHead = false
  let unclosedScript = false
  let unclosedStyle = false
  let text = ""
  let from = 0
  for (let match = htmlBlockOpen.exec(html); match; match = htmlBlockOpen.exec(html)) {
    const name = html.slice(match.index + 1, htmlBlockOpen.lastIndex).toLowerCase()
    if ((name === "head" && unclosedHead) || (name === "script" && unclosedScript) || (name === "style" && unclosedStyle)) continue
    const close = htmlBlockClosers.get(name)
    if (!close) continue
    close.lastIndex = htmlBlockOpen.lastIndex
    if (close.test(html)) {
      text += `${html.slice(from, match.index)} `
      from = htmlBlockOpen.lastIndex = close.lastIndex
    }
    else if (partial) {
      return text + html.slice(from, match.index)
    }
    else if (name === "head") {
      unclosedHead = true
    }
    else if (name === "script") {
      unclosedScript = true
    }
    else if (name === "style") {
      unclosedStyle = true
    }
  }
  return text + html.slice(from)
}

const htmlLineBreak = /(?:<br\s*\/?>|<\/(?:p|div|li|tr|h[1-6])>)/gi

function htmlToText(html: string, partial: boolean): string {
  let lines = html
  if (html.includes("<")) {
    lines = stripHtmlBlocks(html, partial).replace(htmlLineBreak, "\n")
    const tagsEnd = lines.lastIndexOf(">") + 1
    let rest = lines.slice(tagsEnd)
    if (partial) rest = rest.replace(/(?:<[\s\S]*|&[#\w]{0,4})$/, "")
    lines = (tagsEnd > 0 ? lines.slice(0, tagsEnd).replace(/<[^>]+>/g, " ") : "") + rest
  }
  else if (partial) {
    lines = lines.replace(/&[#\w]{0,4}$/, "")
  }
  return lines.includes("&")
    ? lines.replace(/&(amp|gt|lt|nbsp|quot|#39);/g, (_match, entity: string) => htmlEntities.get(entity) ?? " ")
    : lines
}

function normalizeBodyText(input: string, limit: number): string {
  const length = input.length
  let output = ""
  let wsStart = -1
  let newlines = 0
  let started = false
  let chunkStart = 0
  for (let index = 0; index < length; index++) {
    const code = input.charCodeAt(index)
    if (code === 32 || code === 9 || code === 10 || code === 11 || code === 12 || code === 13) {
      if (wsStart === -1) {
        if (index > chunkStart) {
          const segment = started ? input.slice(chunkStart, index) : input.slice(chunkStart, index).trimStart()
          if (segment.length > 0) {
            started = true
            output += segment
            if (output.length >= limit && output.trimEnd().length >= limit) return output.slice(0, limit)
          }
        }
        wsStart = index
        newlines = 0
      }
      if (code === 10) {
        newlines++
      }
      else if (code === 13) {
        newlines++
        if (input.charCodeAt(index + 1) === 10) index++
      }
    }
    else if (wsStart !== -1) {
      if (started) {
        output += newlines >= 2 ? "\n\n" : newlines === 1 ? "\n" : " "
        if (code <= 0x7f && output.length >= limit) return output.slice(0, limit)
      }
      wsStart = -1
      chunkStart = index
    }
  }
  if (wsStart === -1 && chunkStart < length) {
    output += started ? input.slice(chunkStart) : input.slice(chunkStart).trimStart()
  }
  return output.trim().slice(0, limit)
}

export function messageBodyPart(parts: GmailApiPart[]): GmailApiPart | undefined {
  let htmlPart: GmailApiPart | undefined
  for (let index = 0; index < parts.length; index++) {
    const part = parts[index]!
    if (part.filename || (!part.body?.data && !part.body?.attachmentId)) continue
    if (part.mimeType === "text/plain") return part
    if (!htmlPart && part.mimeType === "text/html") htmlPart = part
  }
  return htmlPart
}

const latin1Charsets = new Set(["iso-8859-1", "iso_8859-1", "iso_8859-1:1987", "iso-ir-100", "latin1", "l1", "ibm819", "cp819", "csisolatin1"])
const unsupportedMimeCharsets = new Set(["iso-2022-kr"])
const utf8Charsets = new Set(["utf-8", "utf8", "unicode-1-1-utf-8"])

function createMimeBodyDecoder(charset: string | undefined): (data: string, partial: boolean) => string {
  const normalizedCharset = charset?.trim().toLowerCase()
  if (normalizedCharset && latin1Charsets.has(normalizedCharset)) {
    return (data) => {
      const bytes = decodeBase64UrlBytes(data)
      let text = ""
      for (let start = 0; start < bytes.length; start += 8192) text += String.fromCharCode(...bytes.subarray(start, start + 8192))
      return text
    }
  }
  let decoder: typeof utf8Decoder | undefined
  const getDecoder = (partial: boolean): typeof utf8Decoder => {
    if (decoder) return decoder
    if (!normalizedCharset || utf8Charsets.has(normalizedCharset) || unsupportedMimeCharsets.has(normalizedCharset)) {
      decoder = partial ? new TextDecoder() : utf8Decoder
      return decoder
    }
    if (charset) {
      try {
        decoder = new TextDecoder(charset)
        return decoder
      }
      catch {
        // Untrusted MIME labels outside this host's Encoding Standard support keep UTF-8 replacement decoding.
      }
    }
    decoder = partial ? new TextDecoder() : utf8Decoder
    return decoder
  }
  return (data, partial) => {
    const bytes = decodeBase64UrlBytes(data)
    const active = getDecoder(partial)
    if (active.encoding !== "windows-1252") return active.decode(bytes, { stream: partial })
    return decodeText({ decode: input => active.decode(input, { stream: partial }), encoding: active.encoding }, bytes)
  }
}

export function bodyTextFromPart(part: GmailApiPart | undefined, data: string | undefined, limit: number): string {
  if (!data) return ""
  const contentType = part?.headers?.find(header => header.name.toLowerCase() === "content-type")?.value
  const charset = contentType?.match(/;\s*charset\s*=\s*(?:"([^"\r\n]+)"|([^;\s]+))/i)
  const decodeChunk = createMimeBodyDecoder(charset?.[1] || charset?.[2])
  const isHtml = part?.mimeType === "text/html"
  let offset = 0
  let pendingBase64 = ""
  let decoded = ""
  let totalBase64 = 0
  for (let target = Math.max(limit * 8, 65_536); ; target *= 2) {
    const needed = target - totalBase64
    let chunkBase64 = pendingBase64
    while (chunkBase64.length < needed && offset < data.length) {
      const end = offset + needed - chunkBase64.length
      const slice = offset === 0 && end >= data.length ? data : data.slice(offset, end)
      offset += slice.length
      chunkBase64 += slice.replace(/\s+/g, "")
    }
    const partial = offset < data.length
    let toDecode = chunkBase64
    if (partial) {
      const aligned = chunkBase64.length & ~3
      toDecode = chunkBase64.slice(0, aligned)
      pendingBase64 = chunkBase64.slice(aligned)
    }
    else {
      pendingBase64 = ""
    }
    totalBase64 += toDecode.length
    if (toDecode.length > 0 || !partial) {
      decoded += decodeChunk(toDecode, partial)
    }
    const text = normalizeBodyText(isHtml ? htmlToText(decoded, partial) : decoded, limit)
    if (!partial || text.length >= limit) return text
  }
}

export function bodyText(parts: GmailApiPart[], limit: number): string {
  const part = messageBodyPart(parts)
  return bodyTextFromPart(part, part?.body?.data, limit)
}

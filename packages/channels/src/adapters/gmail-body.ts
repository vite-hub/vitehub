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

export function decodeBase64UrlBytes(data: string): Uint8Array<ArrayBuffer> {
  const base64 = data.replaceAll("-", "+").replaceAll("_", "/")
  const binary = atob(base64.padEnd(base64.length + (4 - base64.length % 4) % 4, "="))
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
  return bytes
}

export function decodeBase64Url(data: string): string {
  return new TextDecoder().decode(decodeBase64UrlBytes(data))
}

export function flattenParts(part: GmailApiPart | undefined, excludeAttachments = false, parts: GmailApiPart[] = []): GmailApiPart[] {
  if (!part) return parts
  const disposition = part.headers?.find(header => header.name.toLowerCase() === "content-disposition")?.value
  if (excludeAttachments && (part.filename || /^\s*attachment(?:\s*;|\s*$)/i.test(disposition ?? ""))) return parts
  parts.push(part)
  for (const child of part.parts || []) flattenParts(child, excludeAttachments, parts)
  return parts
}

const htmlEntities: ReadonlyMap<string, string> = new Map([["amp", "&"], ["gt", ">"], ["lt", "<"], ["nbsp", " "], ["quot", "\""], ["#39", "'"]])

function stripHtmlBlocks(html: string, partial: boolean): string {
  const open = /<(?:style|script|head)/gi
  const closers = new Map([["style", /<\/style>/gi], ["script", /<\/script>/gi], ["head", /<\/head>/gi]])
  let text = ""
  let from = 0
  for (let match = open.exec(html); match; match = open.exec(html)) {
    const name = html.slice(match.index + 1, open.lastIndex).toLowerCase()
    const close = closers.get(name)
    if (!close) continue
    close.lastIndex = open.lastIndex
    if (close.test(html)) {
      text += `${html.slice(from, match.index)} `
      from = open.lastIndex = close.lastIndex
    }
    else if (partial) {
      return text + html.slice(from, match.index)
    }
    else {
      closers.delete(name)
    }
  }
  return text + html.slice(from)
}

function htmlToText(html: string, partial: boolean): string {
  const lines = stripHtmlBlocks(html, partial)
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, "\n")
  const tagsEnd = lines.lastIndexOf(">") + 1
  let rest = lines.slice(tagsEnd)
  if (partial) rest = rest.replace(/(?:<[\s\S]*|&[#\w]{0,4})$/, "")
  return (lines.slice(0, tagsEnd).replace(/<[^>]+>/g, " ") + rest)
    .replace(/&(amp|gt|lt|nbsp|quot|#39);/g, (_match, entity: string) => htmlEntities.get(entity) ?? " ")
}

export function messageBodyPart(parts: GmailApiPart[]): GmailApiPart | undefined {
  const candidates = parts.filter(part => !part.filename && (part.body?.data || part.body?.attachmentId))
  return candidates.find(part => part.mimeType === "text/plain") ?? candidates.find(part => part.mimeType === "text/html")
}

const latin1Charsets = new Set(["iso-8859-1", "iso_8859-1", "iso_8859-1:1987", "iso-ir-100", "latin1", "l1", "ibm819", "cp819", "csisolatin1"])
const unsupportedMimeCharsets = new Set(["iso-2022-kr"])

function decodeMimeBody(data: string, charset: string | undefined, partial: boolean): string {
  const bytes = decodeBase64UrlBytes(data)
  const normalizedCharset = charset?.trim().toLowerCase()
  if (normalizedCharset && unsupportedMimeCharsets.has(normalizedCharset)) return new TextDecoder().decode(bytes, { stream: partial })
  if (normalizedCharset && latin1Charsets.has(normalizedCharset)) {
    let text = ""
    for (let start = 0; start < bytes.length; start += 8192) text += String.fromCharCode(...bytes.subarray(start, start + 8192))
    return text
  }
  let decoder = new TextDecoder()
  try {
    if (charset) decoder = new TextDecoder(charset)
  }
  catch {
    // Untrusted MIME labels outside this host's Encoding Standard support keep UTF-8 replacement decoding.
  }
  return decodeText({ decode: input => decoder.decode(input, { stream: partial }), encoding: decoder.encoding }, bytes)
}

export function bodyText(parts: GmailApiPart[], limit: number): string {
  const part = messageBodyPart(parts)
  const data = part?.body?.data ?? ""
  const contentType = part?.headers?.find(header => header.name.toLowerCase() === "content-type")?.value
  const charset = contentType?.match(/;\s*charset\s*=\s*(?:"([^"\r\n]+)"|([^;\s]+))/i)
  let offset = 0
  let prefix = ""
  for (let length = Math.max(limit * 8, 65_536); ; length *= 4) {
    while (prefix.length < length && offset < data.length) {
      const chunk = data.slice(offset, offset + length - prefix.length)
      offset += chunk.length
      prefix += chunk.replace(/\s+/g, "")
    }
    const partial = offset < data.length
    const decoded = decodeMimeBody(prefix, charset?.[1] || charset?.[2], partial)
    const text = (part?.mimeType === "text/html" ? htmlToText(decoded, partial) : decoded)
      .replace(/\r\n?/g, "\n")
      .replace(/[ \t\f\v]+/g, " ")
      .replace(/ *\n */g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim()
    if (!partial || text.length >= limit) return text.slice(0, limit)
  }
}

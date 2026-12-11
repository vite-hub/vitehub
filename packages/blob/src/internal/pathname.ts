import type { Result } from "@vite-hub/runtime"

import { blobErrors } from "../error-diagnostics.ts"
import { blobHttpError } from "../errors.ts"
import type { BlobErrorCode } from "../types.ts"

// eslint-disable-next-line no-control-regex -- the check must match control characters.
const controlCharacters = /[\u0000-\u001F\u007F]/
const percentEncoded = /%[\da-f]{2}/i

function hasUnpairedSurrogate(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index)
    if (code >= 0xD800 && code <= 0xDBFF) {
      const next = value.charCodeAt(index + 1)
      if (next >= 0xDC00 && next <= 0xDFFF) {
        index++
        continue
      }
      return true
    }
    if (code >= 0xDC00 && code <= 0xDFFF) return true
  }
  return false
}

/** Returns why a decoded pathname is unsafe, or `undefined` when it is valid. A list prefix can be empty. */
export function pathnameIssue(pathname: string, { prefix = false } = {}): string | undefined {
  if (!pathname && !prefix) return "must not be empty"
  if (controlCharacters.test(pathname)) return "must not contain control characters"
  if (hasUnpairedSurrogate(pathname)) return "must contain well-formed Unicode"
  if (percentEncoded.test(pathname)) return "must not contain \"%\" followed by two hex digits after decoding"
  if (pathname.split(/[/\\]/).some(segment => segment === "." || segment === "..")) return "must not contain \".\" or \"..\" segments"
  return undefined
}

export function checkPathname(pathname: string, { prefix = false } = {}): Result<string, BlobErrorCode> {
  const issue = pathnameIssue(pathname, { prefix })
  return issue
    ? [blobErrors.BLOB_PATHNAME_INVALID({ issue, kind: prefix ? "prefix" : "pathname", pathname }), undefined]
    : [undefined, pathname]
}

export function assertValidPathname(pathname: string, options?: { prefix?: boolean }): string {
  const [error, valid] = checkPathname(pathname, options)
  if (error) throw error
  return valid
}

function joinPath(...parts: Array<string | undefined>): string {
  return parts
    .filter((part): part is string => Boolean(part && part.length > 0))
    .join("/")
    .replace(/\/+/g, "/")
    .replace(/^\/+/, "")
}

function splitPath(pathname: string) {
  const segments = pathname.split("/").filter(Boolean)
  const filename = segments.pop() || ""
  const dotIndex = filename.lastIndexOf(".")

  return {
    dir: segments.join("/"),
    ext: dotIndex > 0 ? filename.slice(dotIndex) : "",
    name: dotIndex > 0 ? filename.slice(0, dotIndex) : filename,
  }
}

export function checkBlobPath(pathname: string, options: { addRandomSuffix?: boolean, prefix?: string }): Result<string, BlobErrorCode> {
  const { dir, ext, name } = splitPath(pathname)
  const filename = options.addRandomSuffix
    ? `${name}-${globalThis.crypto.randomUUID().split("-")[0]}${ext}`
    : `${name}${ext}`
  const normalized = joinPath(dir, filename)
  return checkPathname(options.prefix
    ? joinPath(options.prefix, normalized)
    : normalized)
}

export function normalizeBlobPath(pathname: string, options: { addRandomSuffix?: boolean, prefix?: string }): string {
  const [error, normalized] = checkBlobPath(pathname, options)
  if (error) throw blobHttpError(400, error)
  return normalized
}

export function decodePathname(pathname: string): string {
  let decoded: string
  try {
    decoded = decodeURIComponent(pathname)
  }
  catch {
    decoded = pathname
  }
  return decoded.replace(/^\/+/, "")
}

const reservedNamespaces = ["derived", "media"]

export function resolvedParts(pathname: string): string[] {
  const parts: string[] = []
  for (const part of pathname.replaceAll("\\", "/").split("/")) {
    if (part === "..") parts.pop()
    else if (part && part !== ".") parts.push(part)
  }
  return parts
}

export function isReservedPath(pathname: string): boolean {
  const [first, second] = resolvedParts(pathname).map(part => part.toLowerCase())
  if (first === ".vitehub") return true
  return first === "_vitehub" && (second === undefined || reservedNamespaces.includes(second))
}

export function isInternalPath(pathname: string): boolean {
  return resolvedParts(pathname)[0]?.toLowerCase() === ".vitehub"
}

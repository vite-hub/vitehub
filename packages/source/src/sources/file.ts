import { markSourceOrigin } from "@vite-hub/internal/object"
import { defineDriverCapabilities } from "@vite-hub/runtime/capabilities"

import { fileSourceCapabilities } from "../capabilities.ts"
import { sourceErrorDiagnostics } from "../error-diagnostics.ts"
import { lookup } from "mrmime"

import { sourceError, sourcePathError } from "../core/errors.ts"
import { normalizeSafeSourcePath, normalizeSourcePath } from "../core/path.ts"

import type { SingleFileSource, SourceContent, SourceContext } from "../core/types.ts"

export interface FileSourcePathOptions<TKey extends string = string> {
  path: string
  workspacePath?: TKey
  content?: never
  mediaType?: string
}

export interface FileSourceInlineOptions<TKey extends string = string> {
  workspacePath: TKey
  content: SourceContent
  mediaType?: string
  path?: never
}

export type FileSourceOptions<TKey extends string = string> =
  | FileSourcePathOptions<TKey>
  | FileSourceInlineOptions<TKey>

type FileSourceInput<TKey extends string = string> = FileSourceOptions<TKey> | TKey

function normalizeFileSourceOptions<TKey extends string>(input: FileSourceInput<TKey>): FileSourceOptions<TKey> {
  return typeof input === "string" ? { path: input } : input
}

function sourceKey<TKey extends string>(options: FileSourceOptions<TKey>): TKey {
  if (Object.hasOwn(options, "workspacePath") && options.workspacePath) {
    // SAFETY: TKey is the caller's key type; safe path normalization preserves that string key contract.
    return normalizeSafeSourcePath(options.workspacePath) as TKey
  }
  if (Object.hasOwn(options, "path") && options.path) {
    // SAFETY: Normalizing options.path preserves the caller's TKey string key contract.
    return normalizeSourcePath(normalizeSafeSourcePath(options.path)) as TKey
  }
  throw sourceErrorDiagnostics.SOURCE_R0017({ message: "[vitehub] file requires a path or workspacePath." })
}

function resolveSourceRoot(ctx: SourceContext) {
  return ctx.sourceRootDir || ctx.rootDir
}

async function readSourceFile<TKey extends string>(options: FileSourceOptions<TKey>, ctx: SourceContext) {
  if (!Object.hasOwn(options, "path") || !options.path) {
    throw sourceErrorDiagnostics.SOURCE_R0018({ message: "[vitehub] file requires path when content is not provided." })
  }
  const { readFile } = await import("node:fs/promises")
  const content = await readFile(await resolveSafeSourceFilePath(options.path, ctx))
  return content.byteOffset === 0 && content.byteLength === content.buffer.byteLength
    ? new Uint8Array(content.buffer)
    : new Uint8Array(content)
}

async function resolveSafeSourceFilePath(path: string, ctx: SourceContext) {
  const { realpath } = await import("node:fs/promises")
  const { isAbsolute, relative, resolve, sep } = await import("node:path")
  const root = await realpath(resolve(resolveSourceRoot(ctx)))
  const target = await realpath(resolve(root, normalizeSafeSourcePath(path)))
  const rel = relative(root, target)

  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw sourcePathError(path)
  }

  return target
}

const inlineFileSourceCapabilities = defineDriverCapabilities("file", { files: true, revision: false, meta: false }, {
  meta: "An inline file has no metadata. Pass `path` to read a local file with its metadata.",
  revision: "An inline file has no revision.",
})

export function file<const TKey extends string = string>(input: FileSourceInput<TKey>): SingleFileSource<TKey> {
  const options = normalizeFileSourceOptions(input)
  const key = sourceKey(options)
  const mediaType = Object.hasOwn(options, "mediaType") && options.mediaType ? options.mediaType : lookup(key)
  const source: SingleFileSource<TKey> = {
    name: "file",
    capabilities: Object.hasOwn(options, "path") && options.path ? fileSourceCapabilities : inlineFileSourceCapabilities,
    key,
    async getKeys() {
      return [key]
    },
    async hasKey(requestedKey, ctx) {
      if (this && this.getKeys !== originalGetKeys) return (await this.getKeys(ctx)).some(candidate => candidate === requestedKey)
      return requestedKey === key
    },
    async getMeta(requestedKey: TKey, ctx: SourceContext) {
      if (requestedKey !== key) return
      if (!Object.hasOwn(options, "path") || !options.path) return
      const { stat } = await import("node:fs/promises")
      const info = await stat(await resolveSafeSourceFilePath(options.path, ctx))
      return {
        digest: `${info.size}:${info.mtimeMs}`,
      }
    },
    async getItem(requestedKey: TKey, ctx: SourceContext) {
      if (requestedKey !== key) {
        throw sourceError(`[vitehub] file could not find ${JSON.stringify(requestedKey)}.`)
      }
      const content = Object.hasOwn(options, "content") && options.content !== undefined
        ? options.content
        : await readSourceFile(options, ctx)
      return {
        key,
        path: key,
        content,
        mediaType,
      }
    },
  }
  const originalGetKeys = source.getKeys
  return markSourceOrigin(source, "file")
}

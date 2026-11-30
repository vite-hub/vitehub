import type { ForgeProvider, RepoRef } from "forges"
import { forgeDiagnostics } from "../error-diagnostics.ts"

export interface ForgeArchiveOptions {
  /** Branch, tag or commit sha. */
  ref: string
  /** Only `tar.gz` is supported. */
  format?: "tar.gz"
  signal?: AbortSignal
}

/**
 * The repository tree at `ref` as a gzipped tarball stream.
 * Gap: `forges` has no `contents.archive()`. Proposed upstream as `provider.contents.archive(repo, options)`
 * (https://github.com/danielroe/forges/issues/191).
 */
export async function forgeArchive(provider: ForgeProvider, repo: RepoRef, options: ForgeArchiveOptions): Promise<ReadableStream<Uint8Array>> {
  assertArchiveProvider(provider)
  return downloadForgeArchive(provider, repo, options)
}

async function downloadForgeArchive(provider: ForgeProvider, repo: RepoRef, options: ForgeArchiveOptions): Promise<ReadableStream<Uint8Array>> {
  const owner = encodeURIComponent(repo.owner)
  const name = encodeURIComponent(repo.name)
  const ref = options.ref.split("/").map(encodeURIComponent).join("/")
  const path = provider.authKind === "anonymous" && provider.baseUrl.replace(/\/+$/, "") === "https://api.github.com"
    ? `https://codeload.github.com/${owner}/${name}/tar.gz/${ref}`
    : `/repos/${owner}/${name}/tarball/${ref}`
  const response = await provider.request("GET", path, { raw: true, signal: options.signal })
  return response.body
}

export interface ReadForgeArchiveOptions {
  /** Branch, tag or commit sha. A branch or tag resolves to its commit first, so `commit` names the archived tree. */
  ref: string
  /** The largest archive to read, compressed. Pass a non-negative safe integer. Default: 64 MiB. */
  maxBytes?: number
  signal?: AbortSignal
}

export interface ForgeArchive {
  /** The full commit sha of the archived tree. */
  commit: string
  /** The `tar.gz` bytes. */
  bytes: Uint8Array<ArrayBuffer>
}

const defaultArchiveMaxBytes = 64 * 1024 * 1024

/**
 * The repository tree at `ref` as `tar.gz` bytes, with the commit it came from. Reads at most `maxBytes` (64 MiB by
 * default). GitHub only.
 *
 * ```ts
 * const { commit, bytes } = await readForgeArchive(provider, repo, { ref: "main", maxBytes: 32 * 1024 * 1024 })
 * ```
 */
export async function readForgeArchive(provider: ForgeProvider, repo: RepoRef, options: ReadForgeArchiveOptions): Promise<ForgeArchive> {
  assertArchiveProvider(provider)
  const maxBytes = options.maxBytes ?? defaultArchiveMaxBytes
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) {
    throw new RangeError("Pass a non-negative safe integer as maxBytes to readForgeArchive().")
  }
  const commit = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(options.ref)
    ? options.ref
    : await provider.contents.resolveRef(repo, options.ref, { signal: options.signal })
  const tooLarge = () => forgeDiagnostics.FORGE_ARCHIVE_TOO_LARGE({ commit, limit: formatBytes(maxBytes), repo: `${repo.owner}/${repo.name}` })
  const reader = (await downloadForgeArchive(provider, repo, { ref: commit, signal: options.signal })).getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > maxBytes) throw tooLarge()
      chunks.push(value)
    }
  }
  finally {
    await reader.cancel().catch(() => {})
  }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return { commit, bytes }
}

function assertArchiveProvider(provider: ForgeProvider): void {
  if (provider.forge !== "github") {
    throw forgeDiagnostics.FORGE_R0002({ message: `Repository archives are not supported for ${provider.forge}.` })
  }
}

function formatBytes(bytes: number): string {
  const mib = bytes / (1024 * 1024)
  return Number.isInteger(mib) ? `${mib} MiB` : `${bytes} bytes`
}

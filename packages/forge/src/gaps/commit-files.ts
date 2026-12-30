import { Buffer } from "node:buffer"

import { mapWithLimit } from "@vite-hub/internal/concurrency"
import { BranchMovedError } from "forges"
import type { BaseOptions, CommitFilesInput, FileChange, ForgeProvider, RepoRef } from "forges"

import { forgeDiagnostics } from "../error-diagnostics.ts"
import { forgeErrorStatus, forgeResponseError } from "../provider.ts"

/** Git file modes: a regular file, an executable file and a symlink. The content of a symlink is its target. */
export type ForgeFileMode = "100644" | "100755" | "120000"

export interface ForgeFileChange extends FileChange {
  mode?: ForgeFileMode
}

export interface ForgeCommitFilesInput extends Omit<CommitFilesInput, "changes"> {
  changes: ForgeFileChange[]
}

const inlineBlobMaxBytes = 1024 * 1024
const blobUploadConcurrency = 8

function hasLoneSurrogate(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index)
    if (code >= 0xD800 && code <= 0xDBFF) {
      const next = value.charCodeAt(index + 1)
      if (next >= 0xDC00 && next <= 0xDFFF) index++
      else return true
    }
    else if (code >= 0xDC00 && code <= 0xDFFF) {
      return true
    }
  }
  return false
}

function isInlineUtf8(content: ForgeFileChange["content"]): content is string {
  return typeof content === "string"
    && !content.includes("\0")
    && !hasLoneSurrogate(content)
    && Buffer.byteLength(content, "utf8") < inlineBlobMaxBytes
}

/**
 * `provider.contents.commitFiles()` with Git file modes, and the sha of the new commit.
 * Without a `mode` or a GitHub author, the call goes to `commitFiles()`. Every write without a mode is `100644`.
 * Rejects with `BranchMovedError` when the branch no longer points at `expectedHead`, as `commitFiles()` does.
 * Gap: `FileChange` has no mode, so `commitFiles()` cannot write a symlink or an executable file.
 * Proposed upstream as `FileChange.mode` (https://github.com/danielroe/forges/issues/296).
 */
export async function forgeCommitFiles(provider: ForgeProvider, repo: RepoRef, input: ForgeCommitFilesInput, options: BaseOptions = {}): Promise<string> {
  if (!(provider.forge === "github" && input.author) && input.changes.length > 0 && !input.changes.some(change => change.mode)) return (await provider.contents.commitFiles(repo, input, options)).sha
  if (provider.forge !== "github") {
    throw forgeDiagnostics.FORGE_R0005({ message: `Git file modes are not supported for ${provider.forge}.` })
  }
  const signal = options.signal
  const base = `/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/git`
  const branchRef = `heads/${input.branch.split("/").map(encodeURIComponent).join("/")}`
  const readHead = async () => sha((await provider.request<unknown>("GET", `${base}/ref/${branchRef}`, { signal })).data, "object", "branch")
  const parent = input.createFrom === undefined
    ? input.expectedHead ?? await readHead()
    : await provider.contents.resolveRef(repo, input.createFrom, { signal })
  const baseTree = sha((await provider.request<unknown>("GET", `${base}/commits/${encodeURIComponent(parent)}`, { signal })).data, "tree", "commit")
  const stringCounts = new Map<string, number>()
  const nonInlineEncoded = new Map<number, string>()
  const nonInlineLengths = new Set<number>()
  const nonInlineBase64 = new Set<string>()
  for (let index = 0; index < input.changes.length; index++) {
    const content = input.changes[index]!.content
    if (content === null) continue
    if (isInlineUtf8(content)) {
      stringCounts.set(content, (stringCounts.get(content) ?? 0) + 1)
    }
    else {
      const buffer = typeof content === "string" ? Buffer.from(content, "utf8") : Buffer.from(content)
      const encoded = buffer.toString("base64")
      nonInlineEncoded.set(index, encoded)
      nonInlineLengths.add(buffer.byteLength)
      nonInlineBase64.add(encoded)
    }
  }
  const stringEncoded = new Map<string, string>()
  const encodeString = (value: string): string => {
    let encoded = stringEncoded.get(value)
    if (encoded === undefined) {
      encoded = Buffer.from(value, "utf8").toString("base64")
      stringEncoded.set(value, encoded)
    }
    return encoded
  }
  type TreeEntry =
    | { kind: "delete", mode: ForgeFileMode, path: string }
    | { kind: "inline", mode: ForgeFileMode, path: string, content: string }
    | { kind: "blob", mode: ForgeFileMode, path: string, encoded: string }
  const entries: TreeEntry[] = []
  const uniqueBlobs: string[] = []
  const seenBlobs = new Set<string>()
  const addBlob = (mode: ForgeFileMode, path: string, encoded: string) => {
    if (!seenBlobs.has(encoded)) {
      seenBlobs.add(encoded)
      uniqueBlobs.push(encoded)
    }
    entries.push({ encoded, kind: "blob", mode, path })
  }
  for (let index = 0; index < input.changes.length; index++) {
    const change = input.changes[index]!
    const mode = change.mode ?? "100644"
    if (change.content === null) {
      entries.push({ kind: "delete", mode, path: change.path })
      continue
    }
    const existingNonInline = nonInlineEncoded.get(index)
    if (existingNonInline !== undefined || typeof change.content !== "string") {
      addBlob(mode, change.path, existingNonInline ?? Buffer.from(change.content).toString("base64"))
      continue
    }
    const text = change.content
    if ((stringCounts.get(text) ?? 0) > 1) {
      addBlob(mode, change.path, encodeString(text))
      continue
    }
    if (nonInlineLengths.size > 0 && nonInlineLengths.has(Buffer.byteLength(text, "utf8"))) {
      const encoded = encodeString(text)
      if (nonInlineBase64.has(encoded)) {
        addBlob(mode, change.path, encoded)
        continue
      }
    }
    entries.push({ content: text, kind: "inline", mode, path: change.path })
  }
  const blobShas = new Map<string, string>()
  if (uniqueBlobs.length) {
    const uploaded = await mapWithLimit(uniqueBlobs, blobUploadConcurrency, async (content) => {
      const response = await provider.request<unknown>("POST", `${base}/blobs`, { body: { content, encoding: "base64" }, signal })
      return sha(response.data, undefined, "blob")
    })
    for (let index = 0; index < uniqueBlobs.length; index++) {
      blobShas.set(uniqueBlobs[index]!, uploaded[index]!)
    }
  }
  const tree = entries.map((entry) => {
    if (entry.kind === "delete") return { mode: entry.mode, path: entry.path, sha: null, type: "blob" }
    if (entry.kind === "inline") return { content: entry.content, mode: entry.mode, path: entry.path, type: "blob" }
    return { mode: entry.mode, path: entry.path, sha: blobShas.get(entry.encoded)!, type: "blob" }
  })
  const treeSha = sha((await provider.request<unknown>("POST", `${base}/trees`, { body: { base_tree: baseTree, tree }, signal })).data, undefined, "tree")
  const body = { message: input.message, parents: [parent], tree: treeSha }
  let result = (await provider.request<unknown>("POST", `${base}/commits`, { body, signal })).data
  if (input.author) {
    const committer = result instanceof Object && "committer" in result ? result.committer : undefined
    if (!(committer instanceof Object) || !("name" in committer) || typeof committer.name !== "string"
      || !("email" in committer) || typeof committer.email !== "string") {
      throw forgeResponseError("GitHub returned a malformed commit committer response.")
    }
    result = (await provider.request<unknown>("POST", `${base}/commits`, {
      body: { ...body, author: input.author, committer: { name: committer.name, email: committer.email } },
      signal,
    })).data
  }
  const commit = sha(result, undefined, "commit")
  if (input.createFrom !== undefined) {
    await provider.request("POST", `${base}/refs`, { body: { ref: `refs/heads/${input.branch}`, sha: commit }, signal })
    return commit
  }
  try {
    await provider.request("PATCH", `${base}/refs/${branchRef}`, { body: { force: false, sha: commit }, signal })
  }
  catch (error) {
    const status = forgeErrorStatus(error)
    if (status !== 409 && status !== 422) throw error
    const head = await readHead()
    if (head === parent) throw error
    throw new BranchMovedError(`${input.branch} is at ${head}, not ${parent}`, status, "", { forge: provider.forge, instance: provider.instance }, { cause: error })
  }
  return commit
}

function sha(value: unknown, key: "object" | "tree" | undefined, description: string): string {
  const target: unknown = key && value instanceof Object && key in value ? Reflect.get(value, key) : value
  const result: unknown = target instanceof Object && "sha" in target ? target.sha : undefined
  if (typeof result !== "string" || !result) throw forgeResponseError(`GitHub returned a malformed ${description} response.`)
  return result
}

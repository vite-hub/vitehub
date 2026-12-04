import { forgeErrorStatus, forgeProvider, repoRef } from "@vite-hub/forge"

import { contentErrorDiagnostics } from "./error-diagnostics.ts"

import type { Comment, ThreadRef } from "@vite-hub/forge"

import type { ContentDevPreviewsResult } from "./results.ts"

/** The HTML comment that marks the preview comment of a pull request, so a new run updates it instead of adding one. */
export const contentPreviewCommentMarker = "<!-- vitehub-content-previews -->"

/** A Markdown link text that shows the path as it is. */
function linkText(path: string): string {
  return path.replace(/[\\[\]`]/g, character => `\\${character}`)
}

/** What a reader of the pull request needs to know to open the links. Empty for public links. */
function accessNote(result: ContentDevPreviewsResult, command: string): string {
  switch (result.access) {
    case "token":
      return `The pull request is private, so each link has a signed token. Anyone with a link can open the preview until ${result.expiresAt}. Run \`${command}\` again for new links.`
    case "fork":
      return "This pull request comes from a fork. The links open after a maintainer adds the `preview:enabled` label."
    case "closed":
      return "This pull request was closed without a merge, so the links do not open."
    case "unpublished":
      return "The links do not open: the pull request does not make its commit public."
    default:
      return ""
  }
}

/**
 * The Markdown comment with the preview links of a pull request: one link per changed page, and a note when the links
 * are signed or do not open yet. It starts with `contentPreviewCommentMarker`.
 */
export function contentPreviewComment(result: ContentDevPreviewsResult): string {
  const command = `vitehub content previews comment --pr ${result.pull.number}`
  const lines = [contentPreviewCommentMarker, `**Preview** of commit \`${result.sha.slice(0, 7)}\``, ""]
  if (!result.pages.length) lines.push("This pull request changes no pages.")
  else lines.push(...result.pages.map(page => `- [${linkText(page.path)}](${page.url})`))
  const note = accessNote(result, command)
  if (note) lines.push("", note)
  return `${lines.join("\n")}\n`
}

/** The fetch and token of `postContentPreviewComment()`. */
export interface ContentPreviewCommentTarget {
  /** The repository, such as `acme/docs`. */
  repo: string
  pull: number
  token: string
  fetch?: typeof fetch
}

/** The comment that `postContentPreviewComment()` wrote. */
export interface ContentPreviewCommentPosted {
  action: "created" | "updated"
  id: number
  url: string
}

function postedComment(comment: Comment, repo: string, pull: number, action: "created" | "updated"): ContentPreviewCommentPosted {
  const id = Number(comment.ref.id)
  if (!Number.isSafeInteger(id) || !comment.url) {
    throw contentErrorDiagnostics.CONTENT_R0078({ repo, pull, status: 200, action: action === "created" ? "create" : "update" })
  }
  return { action, id, url: comment.url }
}

/**
 * Create the preview comment of a pull request, or update the one that has `contentPreviewCommentMarker`, through the
 * GitHub API. The token needs to write issues and pull requests. Throws `CONTENT_R0078` when GitHub refuses.
 */
export async function postContentPreviewComment(body: string, target: ContentPreviewCommentTarget): Promise<ContentPreviewCommentPosted> {
  const { repo, pull, token } = target
  const github = await forgeProvider({ forge: "github", token, userAgent: "vitehub-content", ...(target.fetch ? { fetch: target.fetch } : {}) })
  const thread: ThreadRef = { forge: github.forge, instance: github.instance, repo: repoRef(github, repo), kind: "pull_request", number: String(pull) }
  let action = "list"
  try {
    let existing: Comment | undefined
    for await (const comment of github.threads.comments(thread)) {
      if (comment.body.startsWith(contentPreviewCommentMarker)) {
        existing = comment
        break
      }
    }
    action = existing ? "update" : "create"
    const written = existing ? await github.threads.updateComment(existing.ref, body) : await github.threads.createComment(thread, body)
    return postedComment(written, repo, pull, existing ? "updated" : "created")
  }
  catch (error) {
    const status = forgeErrorStatus(error)
    throw status === undefined ? error : contentErrorDiagnostics.CONTENT_R0078({ repo, pull, status, action })
  }
}

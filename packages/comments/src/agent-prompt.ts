import type { CommentAnchor } from "./client-types.ts"

/** One thread in a prompt: its messages, where it is on the page, and the URLs of its files. */
export interface CommentsAgentPromptThread {
  n?: number
  id: string
  anchor: CommentAnchor
  /** Oldest first. The first message is the comment. */
  messages: readonly { author: string, body: string }[]
  /** The version of the subject that the thread was started on. */
  revision?: number
  /** The URLs of the files of the comment, such as its screenshot. */
  files?: readonly string[]
}

/** The ViteHub MCP of a Console member, and the linked app that the agent checks before it reads the threads. */
export interface CommentsAgentAccess {
  mcp: string
  /** `name` is the app's name in the Console, such as `Acme Docs`. */
  project: { id: string, teamId: string, url: string, name?: string }
  /** `true` when the member's MCP access may resolve the threads. */
  resolve: boolean
}

export interface CommentsAgentPromptInput {
  /** The page of the threads. */
  url: string
  threads: readonly CommentsAgentPromptThread[]
  agent?: CommentsAgentAccess
}

export function commentsAgentPrompt({ url, threads }: CommentsAgentPromptInput | { url: string, threads: readonly { n: number }[] }): string {
  const link = new URL(url)
  const numbers = threads.map(thread => thread.n)
  if (numbers.length && numbers.every(n => n !== undefined)) {
    link.searchParams.delete("comment")
    for (const n of numbers) link.searchParams.append("comment", String(n))
  }
  return link.href
}

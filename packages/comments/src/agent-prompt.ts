import type { CommentAnchor } from "./types.ts"

/** One thread in a prompt: its messages, where it is on the page, and the URLs of its files. */
export interface CommentsAgentPromptThread {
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
  /** Supply only when the agent can read the selected threads. Otherwise, the prompt includes their contents. */
  agent?: CommentsAgentAccess
}

function where(anchor: CommentAnchor): string {
  if (anchor.kind === "page") return "on the whole page"
  if (anchor.kind === "text") return `on the text "${anchor.exact}" in ${anchor.selector}`
  return `on ${anchor.selector}`
}

function threadLines(thread: CommentsAgentPromptThread): string[] {
  const [comment, ...replies] = thread.messages
  const version = thread.revision === undefined ? "" : ` (version ${thread.revision})`
  return [
    `"${comment?.body ?? ""}" — ${comment?.author ?? "Someone"}, ${where(thread.anchor)}${version}`,
    ...replies.map(reply => `Reply: "${reply.body}" — ${reply.author}`),
    ...(thread.files?.length ? [`Files: ${thread.files.join(" ")}`] : []),
  ]
}

function details(threads: readonly CommentsAgentPromptThread[]): string[] {
  return threads.map((thread, index) => {
    const lines = threadLines(thread)
    if (threads.length === 1) return lines.join("\n")
    return lines.map((line, at) => at === 0 ? `${index + 1}. ${line}` : `   ${line}`).join("\n")
  })
}

/** Use thread references when the agent can read them. Always include available file links. */
export function commentsAgentPrompt({ url, threads, agent }: CommentsAgentPromptInput): string {
  const page = new URL(url).href
  const one = threads.length === 1
  if (agent) {
    const { project, resolve } = agent
    const ids = threads.map(thread => thread.id).join(", ")
    const target = `${new URL(agent.mcp).host}, team ${project.teamId}, app ${project.id}`
    const finish = resolve ? "Reply and resolve only once the fix is live." : "Report the changes and leave the threads open."
    const files = threads.flatMap(thread => thread.files?.length ? [`Files for ${thread.id}: ${thread.files.join(" ")}`] : [])
    return [`Fix ViteHub ${one ? "comment" : "comments"} ${ids} on ${page} (${target}). ${finish}`, ...files].join("\n")
  }
  const heading = `Fix ${one ? "this comment" : `these ${threads.length} comments`} on ${page} and summarize the changes.`
  return [heading, ...details(threads)].join(one ? "\n" : "\n\n")
}

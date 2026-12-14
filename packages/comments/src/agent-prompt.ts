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
  /** Without it, the prompt has no ViteHub MCP steps and asks the agent to report the fixes. */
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

function steps(agent: CommentsAgentAccess | undefined, threads: readonly CommentsAgentPromptThread[]): string[] {
  if (!agent) return ["When you are done, tell me what you changed."]
  const { mcp, project, resolve } = agent
  const ids = threads.map(thread => thread.id)
  const app = project.name ? `"${project.name}" (${project.url})` : project.url
  return [
    `If you have access to the ViteHub MCP (${mcp}), use list_apps to verify team ${project.teamId} and app ${app} (id: ${project.id}). If either differs, ask me to check the app and team. Only after both match, call read_operation with the app id, operation "comments.get", and input { threadId } for each ID in ${JSON.stringify(ids)}.`,
    resolve
      ? "When the fix is live, use run_operation with the app id, operation \"comments.resolve\", and input { threadId, reply }. Say what you changed in the reply. Without MCP access, report the fixes to me."
      : "Report the fixes to me without resolving the threads.",
  ]
}

/** The full text, location, replies and files of the selected threads, with MCP steps when available. */
export function commentsAgentPrompt({ url, threads, agent }: CommentsAgentPromptInput): string {
  const page = new URL(url).href
  const one = threads.length === 1
  const heading = one ? `Fix this comment on ${page}` : `Fix these ${threads.length} comments on ${page}`
  return [heading, ...details(threads), steps(agent, threads).join("\n")].join(one ? "\n" : "\n\n")
}

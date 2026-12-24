import { getGmailMessages, gmailErrorStatus, listGmailMessageIds } from "@vite-hub/channels/server/internal"
import type { GmailClient, GmailMessage } from "@vite-hub/channels/adapters"
import * as v from "valibot"
import { agentDiagnostics } from "../runtime-diagnostics.ts"
import type { AgentCallbackContext, AgentChannelHistoryCollection, AgentChannelHistoryQuery, AgentHostIdentity } from "../types.ts"
import type { agentEnvIdentity } from "./env-identity.ts"

type GmailConnectionHistoryFactory = (context: AgentCallbackContext & { [agentEnvIdentity]: AgentHostIdentity }) => AgentChannelHistoryCollection<GmailMessage>
export const gmailConnectionHistory: WeakMap<AgentChannelHistoryCollection, GmailConnectionHistoryFactory> = new WeakMap()

export function gmailMessagePrompt(message: GmailMessage): string {
  const lines = [
    `From: ${message.from}`,
    `To: ${message.to.join(", ")}`,
    ...(message.cc.length ? [`Cc: ${message.cc.join(", ")}`] : []),
    `Subject: ${message.subject}`,
    ...(message.date ? [`Date: ${message.date}`] : []),
    ...(message.labelIds.length ? [`Labels: ${message.labelIds.join(", ")}`] : []),
    ...(message.attachments.length
      ? [`Attachments: ${message.attachments.map(attachment => `${attachment.filename} (${attachment.mimeType}, ${attachment.size} bytes)`).join(", ")}`]
      : []),
  ]
  return `${lines.join("\n")}\n\n${message.body || message.snippet}`
}

const historyQuerySchema = v.object({
  ids: v.optional(v.array(v.pipe(v.string(), v.minLength(1)))),
  labelIds: v.optional(v.array(v.string())),
  query: v.optional(v.string(), "in:inbox"),
})

type GmailHistoryQuery = v.InferOutput<typeof historyQuerySchema>

/** Past Gmail messages from `messages.list`. The cursor is Gmail's `nextPageToken`. */
export function gmailHistoryCollection(
  resolveClient: () => Promise<GmailClient>,
  bodyLimit: number,
): AgentChannelHistoryCollection<GmailMessage> {
  return {
    async page(options) {
      const query = v.parse(historyQuerySchema, options.query)
      const client = await resolveClient()
      if (query.ids) {
        const ids = [...new Set(query.ids)]
        let start = options.cursor === undefined ? 0 : Number(options.cursor)
        if (options.cursor !== undefined && !(Number.isSafeInteger(start) && start > 0 && start < ids.length)) throw agentDiagnostics.AGENT_R0936({ message: "[vitehub] Invalid Gmail history cursor." })
        while (true) {
          const end = Math.min(ids.length, start + Math.min(Math.max(options.limit ?? 50, 1), 100))
          const items = await getGmailMessages(client, ids.slice(start, end), bodyLimit)
          if (items.length || end === ids.length) return { items, nextCursor: end < ids.length ? String(end) : null }
          start = end
        }
      }
      let cursor = options.cursor
      while (true) {
        let page: { ids: string[], nextPageToken?: string }
        try {
          page = await listGmailMessageIds(client, {
            labelIds: query.labelIds,
            limit: Math.min(Math.max(options.limit ?? 50, 1), 100),
            ...(cursor ? { pageToken: cursor } : {}),
            query: query.query,
          })
        }
        catch (error) {
          if (cursor && gmailErrorStatus(error) === 400) throw agentDiagnostics.AGENT_R0936({ message: "[vitehub] Invalid Gmail history cursor." })
          throw error
        }
        const items = await getGmailMessages(client, page.ids, bodyLimit)
        if (items.length || !page.nextPageToken) return { items, nextCursor: page.nextPageToken ?? null }
        cursor = page.nextPageToken
      }
    },
    async parseQuery(input: AgentChannelHistoryQuery): Promise<GmailHistoryQuery> {
      const { ids, labelIds } = input
      return v.parse(historyQuerySchema, {
        ...input,
        ...(typeof ids === "string" ? { ids: [ids] } : {}),
        ...(typeof labelIds === "string" ? { labelIds: [labelIds] } : {}),
      })
    },
    querySchema: historyQuerySchema,
  }
}

import { getGmailMessages, gmailErrorStatus, listGmailMessageIds } from "@vite-hub/channels/server/internal/gmail"
import type { GmailClient, GmailMessage } from "@vite-hub/channels/adapters"
import * as v from "valibot"
import { agentDiagnostics } from "../runtime-diagnostics.ts"
import type { AgentCallbackContext, AgentChannelHistoryCollection, AgentChannelHistoryQuery, AgentHostIdentity } from "../types.ts"
import type { agentEnvIdentity } from "./env-identity.ts"

type GmailConnectionHistoryFactory = (context: AgentCallbackContext & { [agentEnvIdentity]: AgentHostIdentity }) => AgentChannelHistoryCollection<GmailMessage>
export const gmailConnectionHistory: WeakMap<AgentChannelHistoryCollection, GmailConnectionHistoryFactory> = new WeakMap()

export interface GmailHistoryIdsPage {
  fetchMessages: (ids: readonly string[]) => Promise<GmailMessage[]>
  ids: string[]
  nextCursor: string | null
}

export interface GmailHistoryIdPager {
  pageIds: (options: { cursor?: string, limit?: number, query: unknown, signal?: AbortSignal }) => Promise<GmailHistoryIdsPage>
}

export const gmailHistoryIdPages: WeakMap<AgentChannelHistoryCollection, GmailHistoryIdPager> = new WeakMap()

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
  const pageIds: GmailHistoryIdPager["pageIds"] = async (options) => {
    const query = v.parse(historyQuerySchema, options.query)
    const client = await resolveClient()
    const fetchMessages = async (ids: readonly string[]) => await getGmailMessages(client, ids, bodyLimit)
    if (query.ids) {
      const ids = [...new Set(query.ids)]
      const start = options.cursor === undefined ? 0 : Number(options.cursor)
      if (options.cursor !== undefined && !(Number.isSafeInteger(start) && start > 0 && start < ids.length)) throw agentDiagnostics.AGENT_R0936({ message: "[vitehub] Invalid Gmail history cursor." })
      const end = Math.min(ids.length, start + Math.min(Math.max(options.limit ?? 50, 1), 100))
      return { fetchMessages, ids: ids.slice(start, end), nextCursor: end < ids.length ? String(end) : null }
    }
    let page: { ids: string[], nextPageToken?: string }
    try {
      page = await listGmailMessageIds(client, {
        labelIds: query.labelIds,
        limit: Math.min(Math.max(options.limit ?? 50, 1), 100),
        ...(options.cursor ? { pageToken: options.cursor } : {}),
        query: query.query,
      })
    }
    catch (error) {
      if (options.cursor && gmailErrorStatus(error) === 400) throw agentDiagnostics.AGENT_R0936({ message: "[vitehub] Invalid Gmail history cursor." })
      throw error
    }
    return { fetchMessages, ids: page.ids, nextCursor: page.nextPageToken ?? null }
  }
  const collection: AgentChannelHistoryCollection<GmailMessage> = {
    async page(options) {
      let cursor = options.cursor
      const seen = new Set(cursor ? [cursor] : [])
      while (true) {
        const idPage = await pageIds({ ...options, ...(cursor !== undefined ? { cursor } : {}) })
        const items = await idPage.fetchMessages(idPage.ids)
        if (items.length || !idPage.nextCursor) return { items, nextCursor: idPage.nextCursor }
        if (seen.has(idPage.nextCursor)) throw agentDiagnostics.AGENT_R0936({ message: "[vitehub] Gmail history returned a repeated pagination cursor." })
        seen.add(idPage.nextCursor)
        cursor = idPage.nextCursor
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
  gmailHistoryIdPages.set(collection, { pageIds })
  return collection
}

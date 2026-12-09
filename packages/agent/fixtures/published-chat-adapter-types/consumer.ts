import { discord, slack, teams, telegram } from "@vite-hub/channels/adapters"
import { createAgentChatData } from "@vite-hub/agent/messages"
import type { AgentChatPlatformAdapter } from "@vite-hub/agent"

declare const adapter: AgentChatPlatformAdapter
const resolveAdapter = (): AgentChatPlatformAdapter => adapter

discord({ adapter: resolveAdapter })
slack({ adapter: resolveAdapter })
teams({ adapter: resolveAdapter })
telegram({ adapter: resolveAdapter })

createAgentChatData([
  { data: { title: "Inventory" }, type: "data-title" },
]).get("title", "title") satisfies string | undefined

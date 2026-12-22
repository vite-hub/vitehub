import { discordCapabilities } from "@vite-hub/channels/capabilities"

import { discordConnector } from "../../src/server/internal.ts"
import { defineChatConformance } from "./fake-chat.ts"

defineChatConformance({
  capabilities: discordCapabilities,
  connector: adapter => discordConnector({ adapter: adapter as never }),
  name: "discord",
  recipient: "discord:guild:channel",
})

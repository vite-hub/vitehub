import { telegramCapabilities } from "@vite-hub/channels/capabilities"

import { telegramConnector } from "../../src/server/internal.ts"
import { defineChatConformance } from "./fake-chat.ts"

defineChatConformance({
  capabilities: telegramCapabilities,
  connector: adapter => telegramConnector({ adapter: adapter as never }),
  name: "telegram",
  recipient: "telegram:123",
})

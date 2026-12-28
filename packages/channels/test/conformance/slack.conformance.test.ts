import { slackCapabilities } from "@vite-hub/channels/capabilities"

import { slackConnector } from "../../src/server/internal.ts"
import { defineChatConformance } from "./fake-chat.ts"

defineChatConformance({
  capabilities: slackCapabilities,
  connector: adapter => slackConnector({ adapter: adapter as never }),
  name: "slack",
  recipient: "slack:C123",
  threads: {
    decode: (threadId: string) => {
      const [, channel = "", threadTs = ""] = threadId.split(":")
      return { channel, threadTs }
    },
    encode: ({ channel, threadTs }: { channel: string, threadTs: string }) => `slack:${channel}:${threadTs}`,
  },
})

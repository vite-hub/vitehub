import { teamsCapabilities } from "@vite-hub/channels/capabilities"

import { teamsConnector } from "../../src/server/internal.ts"
import { defineChatConformance } from "./fake-chat.ts"

const serviceUrl = "https://smba.example"
const threads = {
  decode: (threadId: string) => {
    const [, conversationId = "", url = ""] = threadId.split(":")
    return { conversationId: Buffer.from(conversationId, "base64url").toString(), serviceUrl: Buffer.from(url, "base64url").toString() }
  },
  encode: ({ conversationId, serviceUrl: url }: { conversationId: string, serviceUrl: string }) => `teams:${Buffer.from(conversationId).toString("base64url")}:${Buffer.from(url).toString("base64url")}`,
}

defineChatConformance({
  capabilities: teamsCapabilities,
  connector: adapter => teamsConnector({ adapter: adapter as never }),
  name: "teams",
  recipient: threads.encode({ conversationId: "19:general@thread.tacv2", serviceUrl }),
  threads,
})

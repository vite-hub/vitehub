import { runAgent } from "vite-hub/agent"
import { defineChannel } from "vite-hub/channels"
import { webhook } from "vite-hub/channels/adapters"
import { useServerEnv } from "vite-hub/env"

import assistant from "../agents/assistant"

export default defineChannel({
  adapter: webhook({
    kind: "inbox",
    header: "x-inbox-signature",
    secret: () => useServerEnv().inbox.secret,
    signature: { type: "hmac-sha256", prefix: "sha256=" },
  }),
  on: {
    webhook: async (event) => {
      const [error] = await runAgent(assistant, {
        prompt: `An inbox event arrived. Append one line that summarizes it to notes/inbox.md.\n\nEvent ${event.id}:\n${JSON.stringify(event.data).slice(0, 4000)}`,
      })
      if (error) throw error
    },
  },
})

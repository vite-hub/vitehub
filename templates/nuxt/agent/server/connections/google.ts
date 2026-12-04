import { defineConnection } from "vite-hub/connections"
import { google } from "vite-hub/connections/google"
import { useServerEnv } from "vite-hub/env"

export default defineConnection({
  provider: google({
    clientId: () => useServerEnv().google.clientId ?? "",
    clientSecret: () => useServerEnv().google.clientSecret?.unseal() ?? "",
  }),
  scopes: ["https://www.googleapis.com/auth/gmail.readonly"],
  api: { gmail: ["users.messages.list", "users.messages.get", "users.messages.attachments.get"] },
  access: {
    "agent:assistant": { read: true },
  },
})

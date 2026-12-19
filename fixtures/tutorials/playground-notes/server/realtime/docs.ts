import { defineRealtime } from "vite-hub/realtime"

export default defineRealtime({
  access: "public",
  document: {
    workspace: {
      store: { driver: "memory" },
      rules: { "/**": { write: true, mediaType: "text/markdown" } },
    },
  },
})

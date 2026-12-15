import { defineRealtime } from "vite-hub/realtime"

export default defineRealtime({
  access: "public",
  document: { workspace: "docs" },
})

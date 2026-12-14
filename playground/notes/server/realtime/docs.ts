import { defineRealtime } from "vite-hub/realtime"

export default defineRealtime({
  authorize: true,
  identify: () => {
    const guest = Math.floor(Math.random() * 900 + 100)
    return { id: `guest-${guest}-${crypto.randomUUID()}`, name: `Guest ${guest}` }
  },
  document: { workspace: "docs" },
  persistence: false,
})

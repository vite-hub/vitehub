import { defineRealtime } from "vite-hub/realtime"

import { isAdmin } from "../utils/admin"

export default defineRealtime({
  document: false,
  authorize: ({ event }) => isAdmin(event),
})

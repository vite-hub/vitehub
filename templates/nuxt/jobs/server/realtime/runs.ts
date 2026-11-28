import { defineRealtime } from "vite-hub/realtime"

import { isAdmin } from "../utils/admin"

// One room per run. Rooms hold no document: the workflow sends step changes and log lines with notifyRealtimeRoom().
export default defineRealtime({
  document: false,
  authorize: ({ event }) => isAdmin(event),
})

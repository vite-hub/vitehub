import { requireAuth } from "vite-hub/auth/server"
import { defineRealtime } from "vite-hub/realtime"

import { isOwner } from "#shared/jobs"

export default defineRealtime({
  document: false,
  authorize: async ({ event }) => isOwner((await requireAuth(event)).user),
})

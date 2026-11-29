import { defineRealtime } from "vite-hub/realtime"

import { isOwner } from "#shared/jobs"

export default defineRealtime({
  document: false,
  authorize: ({ user }) => isOwner(user),
})

import { defineComments } from "vite-hub/comments"

export const comments = defineComments({
  authorize: ({ user, action }) => action === "read" || action === "write" || Boolean(user),
  rateLimit: { limit: 5, window: "1m" },
})

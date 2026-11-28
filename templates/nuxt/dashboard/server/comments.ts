import { defineComments } from "vite-hub/comments"
import { isTeamMember } from "../shared/team"

export const comments = defineComments({
  authorize: ({ user, action }) => action === "read" || action === "write" || isTeamMember(user),
  rateLimit: { limit: 5, window: "1m" },
})

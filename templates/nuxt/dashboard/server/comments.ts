import { defineComments } from "vite-hub/comments"
import { isTeamMember } from "../shared/team"

export const comments = defineComments({
  authorize: ({ user, action, thread, subject }) => {
    if (isTeamMember(user)) return true
    const page = thread?.subject ?? subject
    return (action === "read" || action === "write") && page?.kind === "page" && page.id.startsWith("/blog/")
  },
  rateLimit: { limit: 5, window: "1m" },
})

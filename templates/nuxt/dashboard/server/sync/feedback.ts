import { invalidateTag } from "vite-hub/cache"
import { defineSync } from "vite-hub/sync"
import { z } from "zod"
import { statuses } from "../../shared/feedback"
import { isTeamMember } from "../../shared/team"
import { feedback } from "../databases/default"

const statusChange = z.object({ id: z.string(), status: z.enum(statuses) })

export default defineSync({
  table: feedback,
  where: ({ user }) => isTeamMember(user) ? {} : false,
  write: false,
  actions: {
    async setStatus({ update, refuse }, args: z.input<typeof statusChange>) {
      const parsed = statusChange.safeParse(args)
      if (!parsed.success) return refuse("Choose a valid feedback status.")
      update(parsed.data.id, { status: parsed.data.status })
      await invalidateTag("feedback")
    },
  },
})

import { invalidateTag } from "vite-hub/cache"
import { defineSync } from "vite-hub/sync"
import * as v from "valibot"
import { statuses } from "../../shared/feedback"
import { isTeamMember } from "../../shared/team"
import { feedback } from "../databases/default"

const statusChange = v.object({ id: v.string(), status: v.picklist(statuses) })

export default defineSync({
  table: feedback,
  where: ({ user }) => isTeamMember(user) ? {} : false,
  write: false,
  actions: {
    async setStatus({ update, refuse }, args: v.InferInput<typeof statusChange>) {
      const parsed = v.safeParse(statusChange, args)
      if (!parsed.success) return refuse("Choose a valid feedback status.")
      update(parsed.output.id, { status: parsed.output.status })
      await invalidateTag("feedback")
    },
  },
})

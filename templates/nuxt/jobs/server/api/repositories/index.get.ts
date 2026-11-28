import { defineEventHandler } from "h3"

import { requireAdmin } from "../../utils/admin"
import { listRepositories } from "../../utils/runs"

export default defineEventHandler(async (event) => {
  await requireAdmin(event)
  return await listRepositories()
})

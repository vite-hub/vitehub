import { defineEventHandler, getRouterParam, HTTPError } from "h3"
import { kv } from "vite-hub/kv"

import type { Run } from "#shared/jobs"

import { requireAdmin } from "../../utils/admin"

export default defineEventHandler(async (event) => {
  await requireAdmin(event)
  const [error, run] = await kv.get<Run>(`runs:${getRouterParam(event, "id")}`)
  if (error) throw error
  if (!run) throw new HTTPError({ status: 404, message: "Run not found." })
  return run
})

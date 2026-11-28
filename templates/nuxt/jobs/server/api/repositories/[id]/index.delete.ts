import { defineEventHandler, getRouterParam } from "h3"
import { kv } from "vite-hub/kv"

import { requireAdmin } from "../../../utils/admin"

export default defineEventHandler(async (event) => {
  await requireAdmin(event)
  const [error] = await kv.delete(`repos:${getRouterParam(event, "id")}`)
  if (error) throw error
  return new Response(null, { status: 204 })
})

import { defineEventHandler } from "h3"
import { kv } from "vite-hub/kv"

import type { Digest } from "#shared/jobs"

import { requireAdmin } from "../utils/admin"

export default defineEventHandler(async (event) => {
  await requireAdmin(event)
  const [listError, page] = await kv.list({ prefix: "digests:" })
  if (listError) throw listError
  const [error, digests] = await kv.getMany<Digest>(page.keys.sort().reverse().slice(0, 20))
  if (error) throw error
  return digests.filter(digest => digest !== null)
})

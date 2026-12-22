import { number } from "valibot"
import { kv } from "vite-hub/kv"
import { defineEventHandler } from "vite-hub/server"

export default defineEventHandler(async () => {
  const [error, visits] = await kv.get("visits", { schema: number() })
  if (error) throw error
  return { visits: visits ?? 0 }
})

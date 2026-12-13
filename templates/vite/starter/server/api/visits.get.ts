import * as v from "valibot"
import { kv } from "vite-hub/kv"
import { defineEventHandler } from "vite-hub/server"

const countSchema = v.pipe(v.number(), v.finite())

export default defineEventHandler(async () => {
  const [error, stored] = await kv.get("visits", { schema: countSchema })
  if (error) throw error
  return { count: stored ?? 0 }
})

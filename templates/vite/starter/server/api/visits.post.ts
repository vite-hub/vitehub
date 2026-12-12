import * as v from "valibot"
import { kv } from "vite-hub/kv"
import { defineEventHandler, readBody } from "vite-hub/server"

const countSchema = v.pipe(v.number(), v.finite())

const visitBodySchema = v.object({
  step: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(100)), 1),
})

export default defineEventHandler(async (event) => {
  const raw: unknown = await readBody(event).catch(() => ({}))
  const parsed = v.safeParse(visitBodySchema, raw ?? {})
  const step = parsed.success ? parsed.output.step : 1

  const [readError, current] = await kv.get("visits", { schema: countSchema })
  if (readError) throw readError

  const count = (current ?? 0) + step
  const [writeError] = await kv.set("visits", count)
  if (writeError) throw writeError

  return { count }
})

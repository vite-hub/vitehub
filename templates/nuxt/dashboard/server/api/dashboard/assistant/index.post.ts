import { defineEventHandler, HTTPError, readValidatedBody } from "h3"
import * as v from "valibot"
import { runAgent } from "vite-hub/agent"
import { requireAuth } from "vite-hub/auth/server"
import { kv } from "vite-hub/kv"
import { requireRateLimit } from "vite-hub/rate-limit"
import { getRuntimeContext } from "vite-hub/runtime"
import assistant from "../../../agents/assistant"

export default defineEventHandler(async (event) => {
  const { user } = await requireAuth(event)
  await requireRateLimit(event, "assistant", { key: user.id, limit: 10, window: "1m" })
  const { prompt } = await readValidatedBody(event, v.object({ prompt: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(2000)) }))
  const [error, result] = await runAgent(assistant, {
    prompt,
    context: { invoker: { id: user.id, kind: "user", label: user.email, meta: { authUserId: user.id } } },
  }, { runtimeContext: getRuntimeContext(event) })
  if (error) {
    console.error(error.cause)
    throw new HTTPError({ status: 502, message: `${error.why} Open Setup to check the AI keys.` })
  }
  const answer = { prompt, text: result.text, at: Date.now() }
  const [saveError] = await kv.set(`assistant:${user.id}`, answer)
  if (saveError) throw saveError
  return answer
})

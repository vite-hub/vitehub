import { number } from "valibot"
import { kv } from "vite-hub/kv"
import { useQueue } from "vite-hub/queue"

export async function load({ cookies }) {
  const [error, stored] = await kv.get("visits", { schema: number() })
  if (error) throw error
  const visits = (stored ?? 0) + 1
  await kv.set("visits", visits)
  const job = await useQueue("welcome-email").send({ email: `visitor-${visits}@example.com` })
  cookies.set("page_cookie", "1", { path: "/" })
  return { visits, job }
}

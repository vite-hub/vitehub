import { number } from "valibot"
import { kv } from "vite-hub/kv"

// Reads KV while the page is prerendered. SvelteKit prerenders in plain Node. On the Cloudflare host the read goes to
// the local KV folder, as it does in a Nitro prerender.
export const prerender = true

export async function load() {
  const [error, visits] = await kv.get("visits", { schema: number() })
  if (error) throw error
  return { visits: visits ?? 0, rendered: Date.now() }
}

import { number } from "valibot"
import { kv } from "vite-hub/kv"

// Reads KV while the page is prerendered. SvelteKit prerenders in plain Node, where a Cloudflare KV binding does not
// exist, so the Cloudflare build leaves this page dynamic. See the findings for the two prerender paths that were tried.
export const prerender = process.env.VITEHUB_HOST !== "cloudflare"

export async function load() {
  const [error, visits] = await kv.get("visits", { schema: number() })
  if (error) throw error
  return { visits: visits ?? 0, rendered: Date.now() }
}

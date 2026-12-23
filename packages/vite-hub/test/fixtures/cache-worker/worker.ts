import { defineCachedFunction } from "../../../src/cache.ts"
import { storedKeys } from "./nitro-cache.ts"

const runs = { plain: 0, stale: 0, tagged: 0 }

const cached = {
  plain: defineCachedFunction(async () => `run ${++runs.plain}`, { maxAge: 3600, name: "plain" }),
  stale: defineCachedFunction(async () => `run ${++runs.stale}`, { maxAge: 1, name: "stale", swr: true }),
  tagged: defineCachedFunction(async () => `run ${++runs.tagged}`, { maxAge: 3600, name: "tagged", tags: ["posts"] }),
}

export default {
  async fetch(request: Request): Promise<Response> {
    const name = new URL(request.url).pathname.slice(1)
    if (name === "stored") return Response.json(storedKeys())
    if (name !== "plain" && name !== "stale" && name !== "tagged") return new Response(null, { status: 404 })
    return new Response(await cached[name]())
  },
}

import { defineCachedFunction } from "../../../src/cache.ts"
import { storedKeys } from "./nitro-cache.ts"

const runs = { plain: 0, stale: 0, tagged: 0 }

const cached = {
  plain: defineCachedFunction(async () => `run ${++runs.plain}`, { maxAge: 3600, name: "plain" }),
  stale: defineCachedFunction(async () => `run ${++runs.stale}`, { maxAge: 1, name: "stale", swr: true }),
  tagged: defineCachedFunction(async () => `run ${++runs.tagged}`, { maxAge: 3600, name: "tagged", tags: ["posts"] }),
}

const early = await defineCachedFunction(async () => "early run", { maxAge: 3600, name: "early" })().catch(error => String(error))

function nestedOptions() {
  let deep: object = {}
  for (let level = 0; level < 130; level++) deep = { deep }
  return Object.assign({ maxAge: 3600, name: "deep" }, { deep })
}

function defineWithNestedOptions(): string {
  try {
    defineCachedFunction(async () => "deep run", nestedOptions())
    return "defined"
  }
  catch (error) {
    return String(error)
  }
}

export default {
  async fetch(request: Request): Promise<Response> {
    const name = new URL(request.url).pathname.slice(1)
    if (name === "stored") return Response.json(storedKeys())
    if (name === "early") return new Response(early)
    if (name === "deep") return new Response(defineWithNestedOptions())
    if (name !== "plain" && name !== "stale" && name !== "tagged") return new Response(null, { status: 404 })
    return new Response(await cached[name]())
  },
}

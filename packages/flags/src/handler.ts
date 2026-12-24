/**
 * The flags route of the browser, below the app base. `GET` answers the `public: true` flags of the visitor, and
 * `PUT <name>` with `{ "value": ... }` stores the visitor's own choice. Each answer is `Cache-Control: private,
 * no-store`, so no shared cache keeps one user's values. A `PUT` from another origin is refused.
 */
import { applicationRequestOrigin } from "@vite-hub/internal/runtime/request-origin"

import { readBrowserFlags, readPublicFlags, setBrowserFlagChoice, type FlagsRequest } from "./runtime.ts"
import { flagsRoute } from "./table-names.ts"

const headers = { "cache-control": "private, no-store", "content-type": "application/json", "vary": "cookie" }

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers })
}

async function readValue(request: Request): Promise<{ value: unknown } | undefined> {
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) return undefined
  try {
    const body: unknown = await request.json()
    return typeof body === "object" && body !== null && Object.hasOwn(body, "value") ? { value: Reflect.get(body, "value") } : undefined
  }
  catch (error) {
    if (error instanceof SyntaxError) return undefined
    throw error
  }
}

function flagName(request: Request): string | undefined {
  const encoded = new URL(request.url).pathname.split(`${flagsRoute}/`)[1] ?? ""
  try {
    return decodeURIComponent(encoded)
  }
  catch {
    return undefined
  }
}

/** The `{ fetch }` of the flags route. `session` is the request that the Auth user comes from, such as the H3 event. */
export async function handleFlagsRequest(request: Request, session: FlagsRequest = request): Promise<Response> {
  const name = flagName(request)
  if (name === undefined) return json({ message: "The flag name in the path is not valid percent-encoding." }, 400)
  if (request.method === "GET" && !name) {
    const [error, data] = await readBrowserFlags(session)
    return error ? json(error.toJSON(), error.status) : json(data)
  }
  if (request.method !== "PUT" || !name) return json({ message: "Use GET for the flags or PUT <name> for a choice." }, 405)
  const origin = request.headers.get("origin")
  if ((origin && origin !== applicationRequestOrigin(request)) || request.headers.get("sec-fetch-site") === "cross-site") return json({ message: "A choice must come from the same origin." }, 403)
  const body = await readValue(request)
  if (!body) return json({ message: "Send { \"value\": ... } as JSON." }, 400)
  const [error] = await setBrowserFlagChoice(session, name, body.value)
  if (error) return json(error.toJSON(), error.status ?? 400)
  return json(await readPublicFlags(session))
}

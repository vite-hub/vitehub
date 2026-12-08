import { answerOf } from "./context.ts"

import type { ConsoleMember } from "./context.ts"

export async function projectRouteAnswer(route: (request: Request, caller: ConsoleMember) => Promise<Response>, caller: ConsoleMember, origin: string, path: string, init: { method?: string, body?: unknown } = {}): Promise<unknown> {
  const { body, method = "GET" } = init
  const request = new Request(`${origin}${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }) })
  return answerOf(await route(request, caller))
}

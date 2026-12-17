import { forwardContentRoom } from "../../../../utils/live-forward.ts"
import { forwardProjectRequest } from "../../../../../src/forward.ts"
import { consoleForwardCaller } from "../../../../../src/caller.ts"
import { operationOfPath, operationRefusalOf } from "../../../../../src/operation-refusal.ts"
import { consoleDiagnosticProblem, consoleProblem, consoleTeamRoute, projectIdOf, spendForwardBudget } from "../../../../utils/console.ts"

const contentRoom = "/_vitehub/realtime/content/"

function appPathOf(request: Request): string {
  const { pathname } = new URL(request.url)
  return pathname.slice(pathname.indexOf("/_vitehub/"))
}

async function refuse(request: Request, refusal: Response): Promise<Response> {
  return appPathOf(request).startsWith(contentRoom) ? refusal : await operationRefusalOf(operationOfPath(request.url), refusal)
}

export default consoleTeamRoute(async (request, caller) => {
  const { projects } = caller
  const id = projectIdOf(request, "/p/")
  const target = await projects.target(id)
  if (!target) return refuse(request, consoleProblem(404, "CONSOLE_PROJECT_NOT_FOUND", "There is no such project, or VITEHUB_CONSOLE_SECRET changed since it was linked."))
  const spent = await spendForwardBudget(caller, id)
  if (spent) return refuse(request, consoleDiagnosticProblem(429, spent.diagnostic, { "retry-after": String(spent.retryAfter) }))
  const url = new URL(request.url)
  const app = appPathOf(request)
  const forward = { caller: consoleForwardCaller(request, caller, target.project.id), key: target.key, url: target.project.url }
  if (app.startsWith(contentRoom)) {
    if ("key" in caller) return new Response(null, { status: 403 })
    return forwardContentRoom(request, forward)
  }
  return forwardProjectRequest(request, forward, `${app}${url.search}`)
}, refuse)

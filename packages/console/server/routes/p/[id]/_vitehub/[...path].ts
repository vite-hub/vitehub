import { forwardContentRoom } from "../../../../../src/live-forward.ts"
import { forwardProjectRequest } from "../../../../../src/forward.ts"
import { consoleForwardCaller } from "../../../../../src/caller.ts"
import { consoleDiagnosticProblem, consoleProblem, consoleTeamRoute, projectIdOf, spendForwardBudget } from "../../../../utils/console.ts"

export default consoleTeamRoute(async (request, caller) => {
  const { projects } = caller
  const id = projectIdOf(request, "/p/")
  const target = await projects.target(id)
  if (!target) return consoleProblem(404, "CONSOLE_PROJECT_NOT_FOUND", "There is no such project, or VITEHUB_CONSOLE_SECRET changed since it was linked.")
  const spent = await spendForwardBudget(caller, id)
  if (spent) return consoleDiagnosticProblem(429, spent.diagnostic, { "retry-after": String(spent.retryAfter) })
  const url = new URL(request.url)
  const app = url.pathname.slice(url.pathname.indexOf("/_vitehub/"))
  const forward = { caller: consoleForwardCaller(request, caller, target.project.id), key: target.key, url: target.project.url }
  if (app.startsWith("/_vitehub/realtime/content/")) {
    if ("key" in caller) return new Response(null, { status: 403 })
    return forwardContentRoom(request, forward)
  }
  return forwardProjectRequest(request, forward, `${app}${url.search}`)
})

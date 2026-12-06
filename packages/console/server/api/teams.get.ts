import { withAuthorization } from "vite-hub/auth/server"

import { consoleActiveTeamOf, consoleJson, consoleKeyCaller, consoleTeams } from "../utils/console.ts"

const withSession = withAuthorization(true, async (_request: Request, authorization) =>
  consoleJson({ teams: await consoleTeams(authorization.user.id, { defaultId: consoleActiveTeamOf(authorization.session) }) }))

export default {
  async fetch(request: Request): Promise<Response> {
    const key = await consoleKeyCaller(request)
    if (key === undefined) return withSession(request)
    return key instanceof Response ? key : consoleJson({ teams: await consoleTeams(key.user.id, { teamId: key.teamId }) })
  },
}

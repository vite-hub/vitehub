import { withAuthorization } from "vite-hub/auth/server"
import { useDatabase } from "vite-hub/database"

import { consoleProjectTeam } from "../../src/projects.ts"
import { consoleJson } from "../utils/console.ts"

export default {
  fetch: withAuthorization(true, async (request: Request, { user }) => {
    const query = new URL(request.url).searchParams
    const teamId = await consoleProjectTeam(useDatabase("default").db, user.id, query.get("project") ?? "", query.get("app"), query.get("kind") === "app")
    return consoleJson({ teamId })
  }),
}

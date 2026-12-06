import { HTTPError } from "vite-hub/server"
import { defineMcpHooks } from "vite-hub/mcp"
import { isTeamMember } from "../shared/team"

export default defineMcpHooks({
  resolveCaller({ caller }) {
    if (!caller || !isTeamMember(caller.user)) throw new HTTPError({ status: 403, message: "Team access is required." })
    return caller
  },
})

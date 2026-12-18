import { archiveProject, consoleTeamRoute, projectIdOf } from "../../../utils/console.ts"

export default consoleTeamRoute(async (request, caller) => archiveProject(caller, projectIdOf(request, "/api/projects/")))

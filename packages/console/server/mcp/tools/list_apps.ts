import { defineMcpTool } from "vite-hub/mcp"
import { z } from "zod"

import { mcpTeamCaller, teamInput } from "../../utils/mcp.ts"

export default defineMcpTool({
  title: "List apps",
  description: "List the apps that your team linked to the ViteHub Console, with the id that the other app tools take. Pass team (see list_teams) to choose the team, else the tools act on the team that you opened last in the Console. A site for Hosted Comments has keyVariable null. Use list_operations to see its operations, read_operation for comments.threads and comments.get, run_operation for comments.reply and comments.resolve, and run_destructive_operation with confirm: true for comments.reopen.",
  input: z.object({ team: teamInput }),
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  handler: async ({ team: teamId }, { caller }) => {
    const { projects, team } = await mcpTeamCaller(caller, teamId)
    return { apps: await projects.list(), team }
  },
})

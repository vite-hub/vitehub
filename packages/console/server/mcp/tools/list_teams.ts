import { defineMcpTool } from "vite-hub/mcp"

import { mcpTeams } from "../../utils/mcp.ts"

export default defineMcpTool({
  title: "List teams",
  description: "List the teams that the person is a member of, each with its id, name, slug, logo, and the person's roles. default is true for the team that the person opened last in the Console: the team that the other tools act on when you do not pass team. Pass the id or slug of a team as team to the other tools to act on that team.",
  annotations: { title: "List teams", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  handler: async (_input, { caller }) => ({ teams: await mcpTeams(caller) }),
})

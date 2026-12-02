import { defineMcpTool } from "vite-hub/mcp"

import { mcpTeamCaller } from "../../utils/mcp.ts"

export default defineMcpTool({
  title: "List apps",
  description: "List the apps that your team linked to the ViteHub Console, with the id that the other app tools take. The tools act on the team that you opened last in the Console. A site for Hosted Comments has keyVariable null. Use list_operations to see its operations, read_operation for comments.threads and comments.get, run_operation for comments.reply and comments.resolve, and run_destructive_operation with confirm: true for comments.reopen.",
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  handler: async (_input, { caller }) => {
    const { projects, team } = await mcpTeamCaller(caller)
    return { apps: await projects.list(), team }
  },
})

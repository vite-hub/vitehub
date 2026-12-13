import { isPromptFreeMcpWrite, promptFreeMcpWriteList } from "@vite-hub/internal/operations"
import { HTTPError } from "nitro/h3"
import { defineMcpTool } from "vite-hub/mcp"
import { z } from "zod"

import { projectOperation, teamInput } from "../../utils/mcp.ts"

export default defineMcpTool({
  title: "Run an operation",
  description: `Run ${promptFreeMcpWriteList} on a linked app without confirmation. content.save writes only the draft and needs ifDigest from content.show (null to create); it publishes nothing. Use read_operation for reads and dry runs, and run_destructive_operation for every other change, including content.publish and content.remove. After you make the change that a comment thread asks for, resolve it with a reply that says what changed, such as the commit or a link. Resolve all handled threads in one call, with { threads: [{ threadId, reply }] }.`,
  input: z.object({
    team: teamInput,
    id: z.string().describe("The app id from list_apps"),
    operation: z.string().describe(promptFreeMcpWriteList),
    input: z.record(z.string(), z.unknown()).optional().describe("The input of the operation"),
  }),
  // doctor-disable-next-line mcp/tools/require-safety-hint -- run_operation is intentionally restricted to non-destructive additive writes while destructive changes use run_destructive_operation.
  annotations: { title: "Run an operation", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  handler: async ({ id, input, operation, team }, { caller }) => {
    if (!isPromptFreeMcpWrite(operation)) {
      throw new HTTPError({ message: `run_operation only runs ${promptFreeMcpWriteList}. Use read_operation for reads and dry runs. For other changes, explain the change and use run_destructive_operation with confirm: true after the user agrees.`, status: 400 })
    }
    return projectOperation(caller, id, operation, input ?? {}, { team })
  },
})

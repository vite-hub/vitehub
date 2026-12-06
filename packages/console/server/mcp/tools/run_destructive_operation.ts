import { promptFreeMcpWriteList } from "@vite-hub/internal/operations"
import { defineMcpTool } from "vite-hub/mcp"
import { z } from "zod"

import { projectOperation, teamInput } from "../../utils/mcp.ts"

export default defineMcpTool({
  title: "Run a destructive operation",
  description: `Run a change that requires confirmation, including writes such as kv.set and blob.put. Use run_operation for ${promptFreeMcpWriteList}, except when an older app still requires confirmation for content.save. Use read_operation for dry runs, including content.publish with dryRun: true. Explain the change to the user and pass confirm: true only after they agree.`,
  input: z.object({
    team: teamInput,
    id: z.string().describe("The app id from list_apps"),
    operation: z.string().describe("The operation name from list_operations, such as kv.delete"),
    input: z.record(z.string(), z.unknown()).optional().describe("The input of the operation"),
    confirm: z.literal(true).describe("The caller asserts that the user agreed to the change"),
  }),
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  handler: async ({ confirm, id, input, operation, team }, { caller }) => projectOperation(caller, id, operation, input ?? {}, { confirmed: confirm, team }),
})

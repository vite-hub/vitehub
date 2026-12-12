import { promptFreeMcpWriteList } from "@vite-hub/internal/operations"
import { defineMcpTool } from "vite-hub/mcp"
import { z } from "zod"

import { projectOperation, teamInput } from "../../utils/mcp.ts"

export default defineMcpTool({
  title: "Read with an operation",
  description: `Run a read or dry run on a linked app, such as kv.list or content.publish with dryRun: true. The app refuses changes. Use run_operation for ${promptFreeMcpWriteList}. See list_operations for inputs and when to use run_destructive_operation.`,
  input: z.object({
    team: teamInput,
    id: z.string().describe("The app id from list_apps"),
    operation: z.string().describe("The operation name from list_operations, such as kv.list"),
    input: z.record(z.string(), z.unknown()).optional().describe("The input of the operation"),
  }),
  annotations: { title: "Read with an operation", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  handler: async ({ id, input, operation, team }, { caller }) => projectOperation(caller, id, operation, input ?? {}, { readOnly: true, team }),
})

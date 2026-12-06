import { promptFreeMcpWriteList } from "@vite-hub/internal/operations"
import { defineMcpTool } from "vite-hub/mcp"
import { z } from "zod"

import { projectOperation, teamInput } from "../../utils/mcp.ts"

export default defineMcpTool({
  title: "List operations",
  description: `List the linked app's operations available to MCP, with their kinds, descriptions, and input JSON Schemas. Use read_operation for reads and dry runs (including content.publish with dryRun: true) and run_operation for ${promptFreeMcpWriteList}. Older apps may still require confirmation for content.save. For those saves and all other changes, use run_destructive_operation with confirm: true only after user approval.`,
  input: z.object({ id: z.string().describe("The app id from list_apps"), team: teamInput }),
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  handler: async ({ id, team }, { caller }) => {
    const project = await projectOperation(caller, id, "project.get", {}, { team })
    if (!project || typeof project !== "object" || !("reference" in project)) return project
    const { reference, ...rest } = project
    return { ...rest, operations: reference }
  },
})

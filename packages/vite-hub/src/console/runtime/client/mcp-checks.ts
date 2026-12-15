/* Check the Console's existing MCP responses. Malformed data must not block inspection. */
import { checkMcpAnswer, mcpReport, normalizeToolList, normalizeToolResult } from "is-mcp-ok"

import type { McpAnswer, McpReport } from "is-mcp-ok"
import type { ConsoleMcpServerInfo } from "../mcp-client"

export { MCP_CLIENT_LABELS, mcpBudgetCost } from "is-mcp-ok"
export { McpAnswers, McpConsole, McpExplorer, mcpItemKey } from "is-mcp-ok/console"

type Input = { server?: ConsoleMcpServerInfo, tools: Record<string, unknown>[] }
  | { name: string, result: Record<string, unknown>, tools?: Record<string, unknown>[] }

export type ConsoleMcpChecks = McpReport | (McpAnswer & { missingTool: boolean }) | { error: string }

export function consoleMcpChecks(input: Input): ConsoleMcpChecks {
  try {
    if ("result" in input) {
      const { tools } = normalizeToolList(input.tools ?? [])
      const call = { name: input.name, result: normalizeToolResult(input.result) }
      const tool = tools.find(candidate => candidate.name === input.name)
      const answer = checkMcpAnswer(call, { tool, tools })
      const clientFindings = tool ? answer.clientFindings : answer.clientFindings.filter(finding => finding.rule !== "claude-code/result-saved-to-file")
      return { ...answer, clientFindings, missingTool: !tool }
    }
    const { server } = input
    const initialize = server && { instructions: server.instructions, protocolVersion: server.protocolVersion, serverInfo: server }
    return mcpReport(normalizeToolList({ initialize, tools: input.tools }))
  }
  catch (error) {
    return { error: error instanceof Error ? error.message : String(error) }
  }
}

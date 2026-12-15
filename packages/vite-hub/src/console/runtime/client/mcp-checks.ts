/* Check the Console's existing MCP responses. Malformed data must not block inspection. */
import { checkMcpAnswer, mcpBudgetCost, mcpReport, normalizeToolList, normalizeToolResult } from "is-mcp-ok"

import type { McpDiagnostic, McpFinding } from "is-mcp-ok"
import type { ConsoleMcpServerInfo } from "../mcp-client"

export { MCP_CLIENT_LABELS, mcpDocsUrl } from "is-mcp-ok"

type Input = { server?: ConsoleMcpServerInfo, tools: Record<string, unknown>[] }
  | { name: string, result: Record<string, unknown>, tools?: Record<string, unknown>[] }

const rank = { error: 2, warn: 1, info: 0 }

export type ConsoleMcpChecks =
  | { error: string }
  | { label: "Tool list" | "Result", tokens: number, findings: (McpDiagnostic | McpFinding)[] }

export function consoleMcpChecks(input: Input): ConsoleMcpChecks {
  try {
    if ("result" in input) {
      const { tools } = normalizeToolList(input.tools ?? [])
      const call = { name: input.name, result: normalizeToolResult(input.result) }
      const answer = checkMcpAnswer(call, { tool: tools.find(tool => tool.name === input.name), tools })
      return summary("Result", answer.tokens, answer.clientFindings)
    }
    const { server } = input
    const initialize = server && { instructions: server.instructions, protocolVersion: server.protocolVersion, serverInfo: server }
    const report = mcpReport(normalizeToolList({ initialize, tools: input.tools }))
    return summary("Tool list", mcpBudgetCost(report.budget), report.diagnostics)
  }
  catch (error) {
    return { error: error instanceof Error ? error.message : String(error) }
  }
}

function summary(label: "Tool list" | "Result", tokens: number, findings: (McpDiagnostic | McpFinding)[]) {
  return { label, tokens, findings: findings.toSorted((a, b) => rank[b.severity] - rank[a.severity]) }
}

/*
 * The is-mcp-ok view of a raw `tools/list` and the server handshake. It supplies the client findings and the Claude
 * token budget reported by the eval.
 *
 * It reads the list as the server sent it, not the schemas that `@ai-sdk/mcp` rewrites, because Claude reads the raw
 * list. It does not run a check by itself: the runner calls it, and a finding never changes an exit code.
 */
import { mcpReport, normalizeToolList, type McpBudget } from "is-mcp-ok"

import type { InitializeResult } from "@ai-sdk/mcp"
import type { McpEvalFinding, McpEvalToolList } from "../eval.ts"

const severityRank = { error: 2, warn: 1, info: 0 }

export function mcpOkReport(toolList: McpEvalToolList, initialize: InitializeResult): { findings: McpEvalFinding[], budget: McpBudget } {
  const list = normalizeToolList({ initialize, tools: toolList.tools })
  const report = mcpReport(list)
  const findings = report.diagnostics
    .toSorted((a, b) => severityRank[b.severity] - severityRank[a.severity])
    .map((diagnostic): McpEvalFinding => ({
      message: diagnostic.brief,
      code: diagnostic.code,
      severity: diagnostic.severity,
      fix: diagnostic.fix,
      ...(diagnostic.tool === undefined ? {} : { tool: diagnostic.tool }),
    }))
  return { findings, budget: report.budget }
}

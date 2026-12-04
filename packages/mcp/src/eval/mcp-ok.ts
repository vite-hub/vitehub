/*
 * The is-mcp-ok view of a raw `tools/list`. It owns the client findings and the Claude token counts that the eval
 * reports, so the numbers match `npx is-mcp-ok` on the same list.
 *
 * It reads the list as the server sent it, not the schemas that `@ai-sdk/mcp` rewrites, because Claude reads the raw
 * list. It does not run a check by itself: the runner calls it, and a finding never changes an exit code.
 */
import { mcpReport, normalizeToolList } from "is-mcp-ok"

import type { McpEvalFinding, McpEvalToolList } from "../eval.ts"

/** The Claude tokens of what a client reads before any call, as `is-mcp-ok` counts them. */
export interface McpEvalTokens {
  /** The tools and the server instructions. */
  total: number
  instructions: number
  tools: Record<string, number>
}

const severityRank = { error: 2, warn: 1, info: 0 }

export function mcpOkReport(toolList: McpEvalToolList, instructions: string | undefined): { findings: McpEvalFinding[], tokens: McpEvalTokens } {
  const list = normalizeToolList({ ...(instructions === undefined ? {} : { initialize: { instructions } }), tools: toolList.tools })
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
  const tokens = { total: report.budget.total + report.budget.instructions, instructions: report.budget.instructions, tools: Object.fromEntries(report.budget.tools.map(tool => [tool.tool, tool.total])) }
  return { findings, tokens }
}

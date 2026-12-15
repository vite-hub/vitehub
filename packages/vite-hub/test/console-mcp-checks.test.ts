import { assert, expect, it } from "vitest"

import { consoleMcpChecks, mcpBudgetCost } from "../src/console/runtime/client/mcp-checks"

it("counts the server instructions once and checks the raw schema", () => {
  const tools = [{ name: "read", inputSchema: { type: "object", properties: { count: { type: "number", default: 1 } } } }]
  const server = {
    capabilities: { completions: false, logging: false, prompts: false, resources: false, tools: true },
    name: "docs",
    instructions: "Read a page by its path.",
  }
  const report = consoleMcpChecks({ server, tools })
  const list = consoleMcpChecks({ tools })
  assert("budget" in list && "budget" in report)
  expect(mcpBudgetCost(list.budget)).toBe(42)
  expect(mcpBudgetCost(report.budget)).toBe(52)
  expect(report.diagnostics).toContainEqual(expect.objectContaining({ code: "MCP0008", tool: "read", clients: expect.arrayContaining(["codex"]) }))
})

it("applies a tool's declared result limit only when that account listed it", () => {
  const tools = [{ name: "read", _meta: { "anthropic/maxResultSizeChars": 2 } }]
  const call = { name: "read", result: { content: [{ type: "text", text: "too long" }] } }
  const report = consoleMcpChecks({ ...call, tools })
  assert("clientFindings" in report)
  expect(report.clientFindings).toContainEqual(expect.objectContaining({ rule: "claude-code/result-saved-to-file" }))
  expect(report.missingTool).toBe(false)
  expect(consoleMcpChecks(call)).toMatchObject({ missingTool: true, tokens: report.tokens, clientFindings: [] })
  const large = { name: "read", result: { content: [{ type: "text", text: "x".repeat(150_000) }] } }
  const unknown = consoleMcpChecks(large)
  assert("clientFindings" in unknown)
  expect(unknown.clientFindings).not.toContainEqual(expect.objectContaining({ rule: "claude-code/result-saved-to-file" }))
})

it("reports malformed MCP data without interrupting the tool list or result", () => {
  expect(consoleMcpChecks({ tools: [{}] })).toMatchObject({ error: expect.stringContaining("name") })
  expect(consoleMcpChecks({ name: "read", result: { content: "invalid" } })).toMatchObject({ error: expect.stringContaining("tools/call") })
})

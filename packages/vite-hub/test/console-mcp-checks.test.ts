import { assert, expect, it } from "vitest"

import { consoleMcpChecks } from "../src/console/runtime/client/mcp-checks"

it("counts the server instructions once and checks the raw schema", () => {
  const tools = [{ name: "read", inputSchema: { type: "object", properties: { count: { type: "number", default: 1 } } } }]
  const server = {
    capabilities: { completions: false, logging: false, prompts: false, resources: false, tools: true },
    name: "docs",
    instructions: "Read a page by its path.",
  }
  const report = consoleMcpChecks({ server, tools })
  assert("findings" in report)
  expect(consoleMcpChecks({ tools })).toMatchObject({ tokens: 42 })
  expect(report.tokens).toBe(52)
  expect(report.findings).toContainEqual(expect.objectContaining({ code: "MCP0008", tool: "read", clients: expect.arrayContaining(["codex"]) }))
})

it("applies a tool's declared result limit only when that account listed it", () => {
  const tools = [{ name: "read", _meta: { "anthropic/maxResultSizeChars": 2 } }]
  const call = { name: "read", result: { content: [{ type: "text", text: "too long" }] } }
  const report = consoleMcpChecks({ ...call, tools })
  assert("findings" in report)
  expect(report.findings).toContainEqual(expect.objectContaining({ rule: "claude-code/result-saved-to-file" }))
  expect(consoleMcpChecks(call)).toMatchObject({ tokens: report.tokens, findings: [] })
})

it("reports malformed MCP data without interrupting the tool list or result", () => {
  expect(consoleMcpChecks({ tools: [{}] })).toMatchObject({ error: expect.stringContaining("name") })
  expect(consoleMcpChecks({ name: "read", result: { content: "invalid" } })).toMatchObject({ error: expect.stringContaining("tools/call") })
})

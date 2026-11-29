import { describe, expect, it } from "vitest"

import { renderAgentNameTypes } from "../src/internal/agent-name-types.ts"

describe("renderAgentNameTypes", () => {
  it("declares each discovered Agent name once, sorted", () => {
    expect(renderAgentNameTypes([{ name: "support" }, { name: "assistant" }, { name: "support" }])).toBe([
      "declare global {",
      "  interface ViteHubAgentRegistry {",
      '    "assistant": true',
      '    "support": true',
      "  }",
      "}",
      "",
      "export {}",
      "",
    ].join("\n"))
  })

  it("declares an empty registry without Agents, so any name type checks", () => {
    expect(renderAgentNameTypes([])).toContain("interface ViteHubAgentRegistry {\n  }")
  })
})

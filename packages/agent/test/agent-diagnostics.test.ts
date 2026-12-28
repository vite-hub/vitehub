import { describe, expect, it, vi } from "vitest"
import { Diagnostic } from "nostics"
import { formatRuntimeDiagnosticError } from "@vite-hub/runtime"

import { defineCapability, normalizeCapabilities } from "../src/capability-runtime.ts"
import { loadAgent } from "../src/index.ts"
import { formatAgentError, toAgentPublicError } from "../src/agent-error.ts"
import { withAgentToolStepReporting } from "../src/tool-runtime.ts"
import { agentGeneratedRuntimeError } from "../src/server/internal.ts"
import { agentDiagnostics, isAgentTypeDiagnostic } from "../src/agent-diagnostics.ts"
import { agentDiagnostics as runtimeDiagnostics } from "../src/runtime-diagnostics.ts"

describe("Agent diagnostics", () => {
  it("shares runtime errors with the full catalog", () => {
    const conflict = runtimeDiagnostics.AGENT_INVOCATION_CLAIM_CONFLICT
    expect(agentDiagnostics.AGENT_INVOCATION_CLAIM_CONFLICT).toBe(conflict)
    expect(agentDiagnostics.is(conflict())).toBe(true)
  })

  it("recognizes journal errors and preserves their input classification", () => {
    const session = agentDiagnostics.AGENT_R1041()
    const table = agentDiagnostics.AGENT_INVOCATIONS_TABLE_PREFIX_INVALID()
    expect(agentDiagnostics.is(session)).toBe(true)
    expect(agentDiagnostics.is(table)).toBe(true)
    expect(isAgentTypeDiagnostic(session)).toBe(true)
    expect(isAgentTypeDiagnostic(table)).toBe(false)
  })

  it("recognizes errors from the standalone State catalog", () => {
    const error = agentDiagnostics.AGENT_R0582({ message: "Invalid queue entry" })
    expect(agentDiagnostics.is(error)).toBe(true)
    expect(isAgentTypeDiagnostic(error)).toBe(true)
    expect(error.fix).toContain("Clear the Agent State queue")
  })

  it("explains a provider CLI version rejection without displaying its JSON envelope", () => {
    const message = "The 'gpt-6-astra' model requires a newer version of Codex. Please upgrade to the latest app or CLI and try again.";
    const error = agentDiagnostics.AGENT_R0726({ message: JSON.stringify({ type: "error", status: 400, error: { type: "invalid_request_error", message } }) });
    expect(error.message).toBe(message);
    expect(error.fix).toContain("Upgrade the Codex CLI in the Agent runner");
  });

  it("preserves unstructured provider failures", () => {
    for (const message of ["Provider disconnected", "{malformed", JSON.stringify({ error: null })]) {
      expect(agentDiagnostics.AGENT_R0726({ message }).message).toBe(message);
    }
  });

  it("preserves the HTTP input-error classification for application errors", () => {
    expect(isAgentTypeDiagnostic(new TypeError("Invalid application input"))).toBe(true)
    expect(isAgentTypeDiagnostic(agentDiagnostics.AGENT_R0004({ message: "Invalid attachment" }))).toBe(true)
    expect(isAgentTypeDiagnostic(new Error("Application failure"))).toBe(false)
    expect(isAgentTypeDiagnostic(agentDiagnostics.AGENT_R0007({ message: "Attachment too large" }))).toBe(false)
  })

  it("keeps missing memory workspace failures classified as server errors", () => {
    for (const code of ["AGENT_R0118", "AGENT_R0119"] as const) {
      expect(isAgentTypeDiagnostic(agentDiagnostics[code]({ message: "Missing workspace" }))).toBe(false)
    }
  })

  it("classifies MCP override contract errors as input errors", () => {
    expect(isAgentTypeDiagnostic(agentDiagnostics.AGENT_R0983({ message: "Invalid MCP input schema" }))).toBe(true)
  })

  it("keeps stable codes in generated Agent runtime errors", () => {
    for (const code of ["AGENT_R0893", "AGENT_R0894", "AGENT_R0895", "AGENT_R0896", "AGENT_R0897"] as const) {
      expect(agentGeneratedRuntimeError(code, "Generated runtime failed.")).toMatchObject({
        code,
        message: "Generated runtime failed.",
      })
    }
  })

  it("reports a duplicate Capability with a code and a fix without logging", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const error = vi.spyOn(console, "error").mockImplementation(() => {})
    try {
      const capability = defineCapability({ id: "search" })
      expect(() => normalizeCapabilities([capability, capability])).toThrowError(expect.objectContaining({
        code: "AGENT_C0009",
        fix: "Remove the duplicate Capability or give each Capability a unique id.",
      }))
      expect(warn).not.toHaveBeenCalled()
      expect(error).not.toHaveBeenCalled()
    }
    finally {
      warn.mockRestore()
      error.mockRestore()
    }
  })

  it("keeps registry suggestions and supplies a repair instruction", async () => {
    await expect(loadAgent("triage", { triager: () => ({}) })).rejects.toMatchObject({
      code: "AGENT_R0001",
      message: expect.stringContaining('Did you mean "triager"?'),
      fix: expect.stringContaining("Use a discovered Agent name"),
    })
    await expect(loadAgent("triager", { triager: () => ({ default: undefined }) })).rejects.toMatchObject({
      code: "AGENT_R0002",
      fix: expect.stringContaining("default export"),
    })
  })

  it.each(["constructor", "toString", "__proto__"])("rejects inherited registry entry %s", async (name) => {
    await expect(loadAgent(name, {})).rejects.toMatchObject({ code: "AGENT_R0001" })
  })

  it("preserves tool diagnostic guidance and the original failure", async () => {
    const failure = new Diagnostic({
      cause: new Error("private provider response"),
      code: "SEARCH_INDEX_MISSING",
      docs: "https://example.com/search",
      fix: "Create the search index before searching.",
      sources: ["server/agents/search.ts:8:3"],
      why: "Search index is missing.",
    })
    const reporter = vi.fn()
    const tools = withAgentToolStepReporting({
      search: { name: "search", execute() { throw failure } },
    }, reporter)

    await expect(tools.search.execute()).rejects.toBe(failure)
    const text = formatRuntimeDiagnosticError(failure)
    expect(reporter).toHaveBeenLastCalledWith({ toolErrors: [expect.objectContaining({ output: text })] })
    expect(text).toContain("SEARCH_INDEX_MISSING")
    expect(text).toContain("Create the search index")
    expect(text).not.toContain("private provider response")
    expect(formatAgentError(JSON.parse(JSON.stringify(failure)))).toBe(text)
    expect(toAgentPublicError(failure, "http")).toEqual({ code: "INTERNAL", error: "Agent request failed." })
  })

  it("maps enforced budget failures with bounded details", () => {
    const error = Object.assign(new Error("Agent budget exceeded."), {
      name: "ViteHubError",
      code: "AGENT_BUDGET_EXCEEDED",
      details: {
        limits: { tokens: { total: 100 }, usd: "1.25" },
        exceeded: [{ actual: 120, limit: 100, metric: "totalTokens" }],
      },
    })
    expect(toAgentPublicError(error, "http")).toEqual({
      code: "AGENT_BUDGET_EXCEEDED",
      error: "Agent budget exceeded.",
      details: {
        limits: { tokens: { total: 100 }, usd: "1.25" },
        exceeded: [{ actual: 120, limit: 100, metric: "totalTokens" }],
      },
    })
  })

  it("keeps cancellation errors unchanged in tool reporting", async () => {
    const failure = new DOMException("Cancelled", "AbortError")
    const tools = withAgentToolStepReporting({
      search: { name: "search", execute() { throw failure } },
    }, vi.fn())
    await expect(tools.search.execute()).rejects.toBe(failure)
  })
})

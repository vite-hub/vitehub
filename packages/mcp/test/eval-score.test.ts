import { describe, expect, it } from "vitest"

import { scoreMcpEvalRun } from "../src/eval.ts"

import type { McpEvalBudgets, McpEvalSavedSample } from "../src/eval.ts"

const budgets: McpEvalBudgets = {
  toolListTokens: 1000,
  resultTokens: 100,
  answerTokens: 50,
  mcpMsPerCall: 100,
  idealCalls: { search: 1, lookup: 2 },
}

function sample(input: { id?: string, sample?: number, calls?: number, tokens?: number, mcpMs?: number, checks?: Array<[string, boolean]>, error?: string }): McpEvalSavedSample {
  return {
    id: input.id ?? "search",
    kind: "bad",
    model: "mock",
    sample: input.sample ?? 1,
    pass: true,
    checks: (input.checks ?? []).map(([name, pass]) => ({ name, pass, reason: "" })),
    calls: Array.from({ length: input.calls ?? 1 }, () => ({ tool: "search-docs", args: {}, executed: true })),
    finalText: "",
    usage: { input: input.tokens ?? 2150, output: 0 },
    steps: [],
    ms: 0,
    mcpMs: input.mcpMs ?? 100,
    ...(input.error ? { error: input.error } : {}),
  }
}

describe("scoreMcpEvalRun", () => {
  it("scores 100 for a sample that stays inside every budget", () => {
    const result = scoreMcpEvalRun([sample({})], budgets)
    expect(result.score).toBe(100)
    expect(result.samples).toEqual([{ id: "search", sample: 1, score: 100, lost: { answer: 0, calls: 0, tokens: 0, time: 0 } }])
  })

  it("charges extra calls, tokens over budget, and MCP time by the share of the budget kept", () => {
    const result = scoreMcpEvalRun([sample({ calls: 3, tokens: 4300, mcpMs: 300 })], budgets)
    expect(result.lost).toEqual({ answer: 0, calls: 20, tokens: 20, time: 10 })
    expect(result.score).toBe(50)
  })

  it("does not reward a sample for beating a budget", () => {
    expect(scoreMcpEvalRun([sample({ calls: 0, tokens: 10, mcpMs: 0 })], budgets).score).toBe(100)
  })

  it("scores 0 for a failed check or an error, but not for maxCalls", () => {
    const result = scoreMcpEvalRun([
      sample({ sample: 1, checks: [["finalTextMust:ok", false]] }),
      sample({ sample: 2, error: "boom" }),
      sample({ sample: 3, checks: [["maxCalls", false], ["calls:search-docs", true]] }),
    ], budgets)
    expect(result.samples.map(item => item.score)).toEqual([0, 0, 100])
    expect(result.samples[0]?.lost).toEqual({ answer: 100, calls: 0, tokens: 0, time: 0 })
  })

  it("does not score a case that has no ideal calls", () => {
    const result = scoreMcpEvalRun([sample({ id: "control", checks: [["finalTextMust:ok", false]] }), sample({ id: "toString" })], budgets)
    expect(result.cases).toEqual([])
    expect(result.samples).toEqual([])
    expect(result.score).toBeUndefined()
  })

  it("means the samples of a case, then the cases", () => {
    const result = scoreMcpEvalRun([
      sample({ sample: 1 }),
      sample({ sample: 2, checks: [["calls:search-docs", false]] }),
      sample({ id: "lookup", calls: 2, tokens: 3 * 1000 + 200 + 50, mcpMs: 200 }),
    ], budgets)
    expect(result.cases.map(item => [item.id, item.score])).toEqual([["search", 50], ["lookup", 100]])
    expect(result.score).toBe(75)
    expect(result.lost).toEqual({ answer: 25, calls: 0, tokens: 0, time: 0 })
  })

  it("rescores the same samples with another budget", () => {
    const samples = [sample({ tokens: 4300 })]
    expect(scoreMcpEvalRun(samples, budgets).score).toBe(80)
    expect(scoreMcpEvalRun(samples, { ...budgets, toolListTokens: 2000 }).score).toBe(100 - 40 * (1 - (2 * 2000 + 100 + 50) / 4300))
  })

  it("throws for a passing scored sample saved before the runner timed samples", () => {
    const { mcpMs: _mcpMs, ...old } = sample({})
    expect(() => scoreMcpEvalRun([old], budgets)).toThrow("no timings")
    expect(scoreMcpEvalRun([{ ...old, error: "boom" }], budgets).score).toBe(0)
  })
})

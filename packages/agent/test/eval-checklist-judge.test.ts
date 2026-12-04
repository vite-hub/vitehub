import { MockLanguageModelV3 } from "ai/test"
import { describe, expect, it } from "vitest"

import { checklistJudge, type AgentObservation } from "../src/eval.ts"
import { createMessage } from "../src/messages.ts"

const observation: AgentObservation = {
  messages: [createMessage({ role: "user", text: "What is the capital of France?" })],
  raw: {},
  scenario: "capital",
  text: "The capital of France is Paris.",
  toolSteps: [{ toolCalls: [{ input: { query: "France capital" }, toolName: "search" }], toolResults: [{ output: "Paris", toolName: "search" }] }],
  variant: "baseline",
}

const checks = [
  { id: "C1", text: "Names Paris." },
  { id: "C2", text: "Gives the population." },
  { id: "C3", text: "Every link works." },
  { id: "C4", text: "Answers in French." },
]

function judgeModel(results: Record<string, unknown>) {
  const prompts: string[] = []
  const model = new MockLanguageModelV3({
    async doGenerate(options) {
      prompts.push(options.prompt.flatMap(message => typeof message.content === "string"
        ? [message.content]
        : message.content.flatMap(part => part.type === "text" ? [part.text] : [])).join("\n"))
      return {
        content: [{ text: JSON.stringify({ results }), type: "text" }],
        finishReason: { raw: "stop", unified: "stop" },
        usage: { inputTokens: { cacheRead: 0, cacheWrite: 0, noCache: 1, total: 1 }, outputTokens: { reasoning: 0, text: 1, total: 1 } },
        warnings: [],
      }
    },
  })
  return { model, prompts }
}

describe("checklistJudge", () => {
  it("scores passed checks over applicable checks and fails a check the model leaves out", async () => {
    const { model, prompts } = judgeModel({
      C1: { evidence: "\"The capital of France is Paris.\"", outcome: "pass" },
      C2: { evidence: "No population is given.", outcome: "fail" },
      C3: { evidence: "The reply has no links.", outcome: "n/a" },
    })
    const scorer = checklistJudge({ checks, context: "Reference: Paris.", model })

    const score = await scorer.score(observation)

    expect(scorer.name).toBe("checklistJudge")
    expect(score.score).toBe(1 / 3)
    expect(score.passed).toBe(false)
    expect(score.reason).toBe("1 of 3 applicable checks passed.")
    expect(score.metadata).toEqual({
      applicable: 3,
      checks: [
        { evidence: "\"The capital of France is Paris.\"", id: "C1", outcome: "pass", text: "Names Paris." },
        { evidence: "No population is given.", id: "C2", outcome: "fail", text: "Gives the population." },
        { evidence: "The reply has no links.", id: "C3", outcome: "n/a", text: "Every link works." },
        { evidence: "The judge returned no result for this check.", id: "C4", outcome: "fail", text: "Answers in French." },
      ],
      passed: 1,
    })
    expect(prompts[0]).toContain("What is the capital of France?")
    expect(prompts[0]).toContain("Reference: Paris.")
    expect(prompts[0]).toContain("- call search: {\"query\":\"France capital\"}")
    expect(prompts[0]).toContain("- result search: \"Paris\"")
    expect(prompts[0]).toContain("C4: Answers in French.")
  })

  it("passes when every applicable check passes", async () => {
    const { model } = judgeModel({
      C1: { evidence: "Says Paris.", outcome: "pass" },
      C2: { evidence: "Not asked.", outcome: "n/a" },
    })
    const score = await checklistJudge({ checks: checks.slice(0, 2), context: () => "Reference: Paris.", model, name: "correctness" }).score(observation)

    expect(score).toMatchObject({ passed: true, score: 1 })
  })

  it("includes call IDs so a result and an error can be matched to the right input", async () => {
    const { model, prompts } = judgeModel({})
    await checklistJudge({ checks, model }).score({
      ...observation,
      toolSteps: [{
        toolCalls: [
          { input: "first", toolCallId: "call-1", toolName: "lookup" },
          { id: "call-2", input: "second", toolName: "lookup" },
        ],
        toolErrors: [{ id: "call-2", output: "not found", toolName: "lookup" }],
        toolResults: [{ output: "found", toolCallId: "call-1", toolName: "lookup" }],
      }],
    })

    expect(prompts[0]).toContain('- call lookup [call-1]: "first"')
    expect(prompts[0]).toContain('- call lookup [call-2]: "second"')
    expect(prompts[0]).toContain('- result lookup [call-1]: "found"')
    expect(prompts[0]).toContain('- error lookup [call-2]: "not found"')
  })

  it("fails a pass or n/a without string evidence, without discarding valid results", async () => {
    const { model } = judgeModel({
      C1: { outcome: "pass" },
      C2: { evidence: 2, outcome: "n/a" },
      C3: { evidence: "No links.", outcome: "pass" },
      C4: { evidence: "Not sure.", outcome: "unknown" },
    })
    const score = await checklistJudge({ checks, model }).score(observation)

    expect(score).toMatchObject({
      metadata: {
        applicable: 4,
        checks: [
          { evidence: "The judge returned no valid result for this check.", outcome: "fail" },
          { evidence: "The judge returned no valid result for this check.", outcome: "fail" },
          { evidence: "No links.", outcome: "pass" },
          { outcome: "fail" },
        ],
        passed: 1,
      },
      passed: false,
      score: 1 / 4,
    })
  })

  it("scores 0 when no check applies", async () => {
    const { model } = judgeModel({ C1: { evidence: "No reply.", outcome: "n/a" } })
    const score = await checklistJudge({ checks: checks.slice(0, 1), model }).score(observation)

    expect(score).toMatchObject({ passed: false, reason: "No check applied.", score: 0 })
  })

  it("rejects an empty list and duplicate ids", () => {
    const { model } = judgeModel({})
    expect(() => checklistJudge({ checks: [], model })).toThrow(/at least one check/)
    expect(() => checklistJudge({ checks: [checks[0]!, checks[0]!], model })).toThrow(/unique/)
  })
})

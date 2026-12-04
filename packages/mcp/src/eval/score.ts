/*
 * The MCP efficiency score of a run. It owns the math from the saved samples of a run to a score from 0 to 100.
 * A score is always computed from samples and budgets, never stored, so a changed budget rescores an old run.
 *
 * A sample that fails a check other than `maxCalls`, or has an error, scores 0. One that passes scores up to 40 for
 * calls, 40 for tokens, and 20 for MCP time, each the share of its budget that it kept. The calls component
 * already charges every call over the ideal, so `maxCalls` does not fail a scored sample.
 * A case that has no entry in `idealCalls`, such as a control, is not scored.
 *
 * It does not read files and does not know the runner.
 */
import { mcpErrorDiagnostics } from "../error-diagnostics.ts"

import type { McpEvalSavedSample } from "../eval.ts"

/** What a perfect server would cost. A budget changes on purpose: every run is rescored with it. */
export interface McpEvalBudgets {
  /** The tokens of the tool list, which every model step reads. */
  toolListTokens: number
  /** The tokens of one tool result, which every later step reads again. */
  resultTokens: number
  /** The tokens of the final answer. */
  answerTokens: number
  /** The milliseconds of MCP time that one call may take. */
  mcpMsPerCall: number
  /**
   * The calls that a perfect server would need for each case ID, not what today's server forces. Only the cases listed
   * here are scored. It lives in the budgets and not in the case, so a changed ideal does not change the case hash
   * and does not make a baseline stale.
   */
  idealCalls: Record<string, number>
}

/** The points that a sample or a case lost, by cause. They add up to 100 minus the score. */
export interface McpEvalLost {
  answer: number
  calls: number
  tokens: number
  time: number
}

export interface McpEvalSampleScore {
  id: string
  sample: number
  score: number
  lost: McpEvalLost
}

export interface McpEvalCaseScore {
  id: string
  /** The mean score of the samples of the case. */
  score: number
  lost: McpEvalLost
}

export interface McpEvalScore {
  /** The mean score of the scored cases, or undefined when no case was scored. */
  score: number | undefined
  lost: McpEvalLost
  cases: McpEvalCaseScore[]
  samples: McpEvalSampleScore[]
}

const mean = (values: number[]) => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0
const sumLost = (lost: McpEvalLost) => lost.answer + lost.calls + lost.tokens + lost.time
const meanLost = (rows: McpEvalLost[]): McpEvalLost => ({
  answer: mean(rows.map(row => row.answer)),
  calls: mean(rows.map(row => row.calls)),
  tokens: mean(rows.map(row => row.tokens)),
  time: mean(rows.map(row => row.time)),
})

function lostPoints(sample: McpEvalSavedSample, ideal: number, budgets: McpEvalBudgets): McpEvalLost {
  const passed = !sample.error && sample.checks.every(check => check.pass || check.name === "maxCalls")
  if (!passed) return { answer: 100, calls: 0, tokens: 0, time: 0 }
  if (sample.mcpMs === undefined) {
    throw mcpErrorDiagnostics.MCP_EVAL_RUN_INVALID({ message: `${sample.id} sample ${sample.sample} has no timings, so it cannot be scored. Run it again with a newer @vite-hub/mcp.` })
  }
  const tokens = sample.usage.input + sample.usage.output
  const tokenBudget = (ideal + 1) * budgets.toolListTokens + ideal * budgets.resultTokens + budgets.answerTokens
  const calls = Math.min(1, (ideal + 1) / (sample.calls.length + 1))
  const tokenShare = Math.min(1, tokenBudget / tokens)
  const time = Math.min(1, budgets.mcpMsPerCall * (ideal + 1) / (sample.mcpMs + budgets.mcpMsPerCall))
  return { answer: 0, calls: 40 * (1 - calls), tokens: 40 * (1 - tokenShare), time: 20 * (1 - time) }
}

/** Scores the samples of one run against the budgets. It throws when a scored sample that passed has no `mcpMs`. */
export function scoreMcpEvalRun(samples: McpEvalSavedSample[], budgets: McpEvalBudgets): McpEvalScore {
  const perCase = new Map<string, McpEvalLost[]>()
  const scored: McpEvalSampleScore[] = []
  for (const sample of samples) {
    const ideal = Object.hasOwn(budgets.idealCalls, sample.id) ? budgets.idealCalls[sample.id] : undefined
    if (ideal === undefined) continue
    const lost = lostPoints(sample, ideal, budgets)
    perCase.set(sample.id, [...perCase.get(sample.id) ?? [], lost])
    scored.push({ id: sample.id, sample: sample.sample, score: 100 - sumLost(lost), lost })
  }
  const cases = [...perCase].map(([id, rows]) => ({ id, score: 100 - mean(rows.map(sumLost)), lost: meanLost(rows) }))
  const lost = meanLost(cases.map(item => item.lost))
  return { score: cases.length ? 100 - sumLost(lost) : undefined, lost, cases, samples: scored }
}

/*
 * The offline gateways match lowercase literals at Unicode word boundaries.
 * Keep long names on the regular expression path so engine size errors still reach the caller.
 */
import { answers } from "@vite-hub/gateways/testing"

import type { AiGatewayAsk, AskAnswers, AskQuestion } from "@vite-hub/gateways"
import type { ChoicesPlan } from "./types.ts"

const maxNameLengthForPrefilter = 1024
const edge = String.raw`[\p{L}\p{M}\p{N}_]`
const wordPattern = (pattern: string) => new RegExp(`(?<!${edge})${pattern}(?!${edge})`, "u")

function matchOption(text: string, option: { aliases?: readonly string[], label: string }): "exclude" | "include" | "none" {
  let named = false
  for (const name of [option.label, ...option.aliases ?? []]) {
    if (!name.trim()) continue
    const lower = name.toLowerCase()
    if (lower.length <= maxNameLengthForPrefilter && !text.includes(lower)) continue
    const pattern = lower.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    if (!wordPattern(pattern).test(text)) continue
    if (wordPattern(String.raw`(?:except|not|without)\s+(?:${edge}+\s+)?${pattern}`).test(text)) return "exclude"
    named = true
  }
  return named ? "include" : "none"
}

/**
 * An offline gateway that answers by word match, for get-started and local dev without an API key. It is not a model:
 * an option is included when the text names its label or one of its aliases as whole words, and excluded when "except",
 * "not", or "without" comes before that name. A single group without inference chooses the first named option that is
 * not excluded. An infer group also matches words of five letters or more from the option descriptions. Text with the
 * word "unsupported" fails the supported check, so you can see `DECISIONS_R0004`.
 */
export function wordGateway(): { ask: AiGatewayAsk } {
  return createWordGateway(true)
}

export function keylessWordGateway(): { ask: AiGatewayAsk } {
  return createWordGateway(false)
}

function createWordGateway(unsupportedWord: boolean): { ask: AiGatewayAsk } {
  const ask: AiGatewayAsk = async (state, questions, options) => {
    options?.signal?.throwIfAborted()
    // SAFETY: defineChoices() sends the state that buildPlan() makes.
    const { groups, query } = state as ChoicesPlan["state"]
    const text = query.toLowerCase()
    const answer = (key: string, question: AskQuestion) => {
      if (key === "supported") return answers.chance(unsupportedWord && wordPattern("unsupported").test(text) ? 0.1 : 0.95)
      const [, groupIndex, optionIndex] = /^g(\d+)(?:_o(\d+))?$/.exec(key) ?? []
      const group = groups[Number(groupIndex)]
      if (!group || question.type !== "choice") return answers.first(question)
      if (optionIndex !== undefined) {
        return answers.choice(question, matchOption(text, group.options[Number(optionIndex)]!), 0.9)
      }
      if (group.infer) {
        const criteriaWords = (label: string) => {
          const criteria = question.criteria[label]
          return typeof criteria === "string" ? criteria.toLowerCase().match(/\w{5,}/g) ?? [] : []
        }
        const fit = group.options.find(option => matchOption(text, option) !== "none" || criteriaWords(option.label).some(word => text.includes(word)))
        return answers.choice(question, (fit ?? group.options[0]!).label, fit ? 0.8 : Math.max(0.4, 1 / group.options.length))
      }
      const best = group.options.find(option => matchOption(text, option) === "include")
      return answers.choice(question, best?.label ?? "(none)", best ? 0.8 : 0.9)
    }
    const entries = Object.entries(questions).map(([key, question]) => [key, answer(key, question)] as const)
    options?.onUsage?.({ provider: "scripted", usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 } })
    return [undefined, Object.fromEntries(entries) as AskAnswers<typeof questions>]
  }
  return { ask }
}

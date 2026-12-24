import type { GenerateTextResult, ModelMessage, ToolSet } from "ai"

import type { PluginHookTurn } from "./plugin-hooks.ts"

type GenerateResult = GenerateTextResult<ToolSet, never, never>

/**
 * Run plugin `Stop` hooks after a `generate` run that ended normally, and run the Agent again while they ask to
 * continue. A run that waits for a tool approval ends with `tool-calls`, so it does not stop. The reasons reach the
 * model through steering. The result keeps the steps and response messages of every run; SDK getters read the combined steps
 * through the proxy while final-step fields still refer to the last answer.
 */
export async function continueAfterStop(
  plugins: Pick<PluginHookTurn, "stop">,
  callInput: Record<string, unknown>,
  reviewedInput: { messages?: ModelMessage[] },
  first: GenerateResult,
  generate: (input: Record<string, unknown>) => Promise<GenerateResult>,
): Promise<GenerateResult> {
  const { messages: _messages, prompt: _prompt, ...settings } = callInput
  const steps: GenerateResult["steps"][number][] = []
  const messages: ModelMessage[] = []
  let result = first
  while (result.finishReason === "stop" && await plugins.stop()) {
    steps.push(...result.steps)
    messages.push(...result.responseMessages)
    const lastResponse = result.steps.at(-1)?.response.messages ?? []
    result = await generate({ ...settings, messages: [...(reviewedInput.messages ?? []), ...lastResponse] })
  }
  if (!steps.length) return result
  return new Proxy(result, {
    get: (target, key, receiver) => key === "steps"
      ? [...steps, ...target.steps]
      : key === "responseMessages" ? [...messages, ...target.responseMessages] : Reflect.get(target, key, receiver),
  })
}

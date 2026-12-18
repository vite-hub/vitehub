import type { GenerateTextResult, ModelMessage, ToolSet } from "ai"

import type { PluginHookTurn } from "./plugin-hooks.ts"

type GenerateResult = GenerateTextResult<ToolSet, never, never>

/**
 * Run plugin `Stop` hooks after a `generate` run that ended normally, and run the Agent again while they ask to
 * continue. A run that waits for a tool approval ends with `tool-calls`, so it does not stop. The reasons reach the
 * model through steering. The result keeps the steps and response messages of every run; it reads every other field
 * without a receiver, which keeps the private fields of AI SDK results working.
 */
export async function continueAfterStop(
  plugins: Pick<PluginHookTurn, "stop">,
  callInput: Record<string, unknown>,
  first: GenerateResult,
  generate: (input: Record<string, unknown>) => Promise<GenerateResult>,
): Promise<GenerateResult> {
  const { messages: initial, prompt, ...settings } = callInput
  // SAFETY: getCallInput() gives either a string prompt or AI SDK model messages.
  const history = typeof prompt === "string" ? [{ content: prompt, role: "user" } as ModelMessage] : initial as ModelMessage[]
  const steps: GenerateResult["steps"][number][] = []
  const messages: ModelMessage[] = []
  let result = first
  while (result.finishReason === "stop" && await plugins.stop()) {
    steps.push(...result.steps)
    messages.push(...result.response.messages)
    result = await generate({ ...settings, messages: [...history, ...messages] })
  }
  if (!steps.length) return result
  return new Proxy(result, {
    get: (target, key) => key === "steps"
      ? [...steps, ...target.steps]
      : key === "response" ? { ...target.response, messages: [...messages, ...target.response.messages] } : Reflect.get(target, key),
  })
}

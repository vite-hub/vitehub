import { isAsyncIterable } from "./stream-result.ts"
import type { PluginHookTurn } from "./plugin-hooks.ts"
import type { AgentToolExecutionContext, AgentToolSet } from "../types.ts"

const AsyncGeneratorFunction = Object.getPrototypeOf(async function* () {}).constructor

/** SDK tools added during preparation can stream intermediate values before the final result. */
export function preparedPluginTools(tools: AgentToolSet, hooks: Pick<PluginHookTurn, "beforeTool" | "afterTool">, signal?: AbortSignal, collect?: (event: unknown) => void): AgentToolSet {
  return Object.fromEntries(Object.entries(tools).map(([name, tool]) => {
    const execute = tool.execute
    if (!execute) return [name, tool]
    async function* run(input: unknown, context?: AgentToolExecutionContext) {
      const call = { context, id: context?.toolCallId || crypto.randomUUID(), input, name, tool }
      await hooks.beforeTool(call)
      signal?.throwIfAborted()
      context?.abortSignal?.throwIfAborted()
      let output: unknown
      try {
        const value = await execute!.call(tool, input, context)
        if (isAsyncIterable(value)) {
          for await (const part of value) {
            output = part
            yield part
          }
        }
        else {
          output = value
          yield value
        }
      }
      catch (error) {
        if (!signal?.aborted && !context?.abortSignal?.aborted) await hooks.afterTool({ ...call, error })
        throw error
      }
      await hooks.afterTool({ ...call, output })
      collect?.({ output, toolName: name, type: "tool-result" })
    }
    const complete = async (input: unknown, context?: AgentToolExecutionContext) => {
      let final: unknown
      for await (const part of run(input, context)) final = part
      return final
    }
    const streaming = execute instanceof AsyncGeneratorFunction
    return [name, { ...tool, execute: streaming ? run : complete }]
  }))
}

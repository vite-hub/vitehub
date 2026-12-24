/*
 * Applies the hooks of loaded plugins in the AI SDK model Driver (Agent Plugins specification 1.1.0, sections 7.3.4
 * to 7.3.8).
 *
 * `agentPlugins()` creates one `PluginHooks` for each Invocation whose plugins have hook handlers and closes it with
 * the Invocation. The Driver opens one `PluginHookTurn` for each model run of the root Agent, with one `session_id`:
 * the chat session, else the Invocation.
 * - `submit` runs `SessionStart` when the run has no earlier assistant message, then `UserPromptSubmit`. A denial
 *   throws `AGENT_PLUGIN_PROMPT_DENIED` before the first model request. Otherwise the context of both reaches that
 *   request through steering. `review` runs `UserPromptSubmit` for input that steers the running turn.
 * - `beforeTool` and `afterTool` run `PreToolUse` and `PostToolUse` around each tool call with one `tool_use_id`. A
 *   denial fails the call with `AGENT_PLUGIN_TOOL_DENIED` and its reasons. `PostToolUse` context reaches the next step.
 * - `stop` runs `Stop` when a `generate` run ends normally and returns the reasons of one continuation, at most
 *   `maxContinuations` in a row. A stream cannot grow after it ends, so a streamed run does not run `Stop`; section 7.3.8
 *   limits the event to the modes where the client implements continuation.
 * A handler that fails gives no decision and no context and adds a report to its plugin. It never stops the turn.
 */
import { pluginDiagnostics } from "../plugin-diagnostics.ts"
import { projectPluginToolProfile, projectPluginToolResultProfile } from "./plugin-tool-profile.ts"

import type { ModelMessage, PrepareStepFunction, ToolSet } from "ai"
import type { AgentToolExecutionContext, AgentToolSet } from "../types.ts"
import type { PluginHookEventRun } from "./plugin-hook-runner.ts"
import type { PluginHookEvent, PluginHookInput, PluginReport } from "@vite-hub/internal/agent-plugins"

export interface PluginHooks {
  /** Run one event occurrence. `undefined` when no handler runs, which is no opinion. */
  run: <TEvent extends PluginHookEvent>(event: TEvent, fields: Omit<PluginHookInput<TEvent>, "hook_event_name">, signal?: AbortSignal) => Promise<PluginHookEventRun<TEvent> | undefined>
  report: (plugin: string, report: PluginReport) => Promise<void>
  close: () => Promise<void>
}

/** One tool call. `id` is the `tool_use_id` of both events. */
export interface PluginToolCall {
  context?: AgentToolExecutionContext
  id: string
  input: unknown
  name: string
  tool: unknown
}

export type PluginPromptReview = { denied: string } | { context: string[] }

export interface PluginHookTurn {
  pendingContext: string[]
  reviewedPrompt: (texts: string[]) => void
  fallbackPrompt: () => string
  submit: (prompt: string) => Promise<void>
  review: (prompt: string) => Promise<PluginPromptReview>
  beforeTool: (call: PluginToolCall) => Promise<void>
  afterTool: (call: PluginToolCall & ({ output: unknown } | { error: unknown })) => Promise<void>
  stop: () => Promise<string[] | undefined>
}

const maxContinuations = 4
const hooksByInvocation = new WeakMap<object, PluginHooks>()

export function setPluginHooks(invocationContext: object, hooks: PluginHooks): void {
  hooksByInvocation.set(invocationContext, hooks)
}

export function getPluginHooks(invocationContext: object): PluginHooks | undefined {
  return hooksByInvocation.get(invocationContext)
}

function promptSnapshot(messages: ModelMessage[]) {
  return messages.map((message) => {
    if (message.role !== "user") return { role: message.role }
    const text = typeof message.content === "string"
      ? message.content
      : message.content.flatMap(part => part.type === "text" ? [part.text] : []).join("\n")
    return { role: message.role, text }
  })
}

function retainedPrefix(previous: ReturnType<typeof promptSnapshot>, current: ReturnType<typeof promptSnapshot>) {
  let retained = 0
  for (const [index, message] of previous.entries()) {
    const next = current[index]
    if (message.role !== next?.role || message.text !== next.text) break
    if (message.role === "assistant" || index === previous.length - 1) retained = index + 1
  }
  return retained
}

function changedUserTexts(previous: ReturnType<typeof promptSnapshot>, current: ReturnType<typeof promptSnapshot>, prepared?: ReturnType<typeof promptSnapshot>) {
  const retained = Math.max(retainedPrefix(previous, current), prepared ? retainedPrefix(prepared, current) : 0)
  return current.slice(retained).flatMap(message => message.text === undefined ? [] : [message.text])
}

export interface PluginHookTurnOptions {
  /** Absolute working directory of the Agent. */
  cwd: string
  /** Whether this run starts its session. */
  newSession: boolean
  sessionId: string
  signal?: AbortSignal
  /** Give text to the next model request. */
  addContext: (texts: string[]) => void
}

export function openPluginHookTurn(hooks: PluginHooks, options: PluginHookTurnOptions): PluginHookTurn {
  const common = { cwd: options.cwd, session_id: options.sessionId }
  const run = <TEvent extends PluginHookEvent>(event: TEvent, fields: Omit<PluginHookInput<TEvent>, "hook_event_name" | "cwd" | "session_id">) =>
    // SAFETY: `fields` and `common` together are the fields of `event` other than `hook_event_name`.
    hooks.run(event, { ...common, ...fields } as Omit<PluginHookInput<TEvent>, "hook_event_name">, options.signal)
  let fallback: string[] = []
  const pendingContext: string[] = []
  function addContext(texts: string[]) {
    pendingContext.push(...texts)
    options.addContext(texts)
  }
  let continuations = 0
  const review = async (prompt: string): Promise<PluginPromptReview> => {
    const result = (await run("UserPromptSubmit", { prompt }))?.result
    if (result?.decision === "deny") return { denied: result.reasons.join("\n") }
    return { context: result?.additionalContext ?? [] }
  }
  return {
    pendingContext,
    reviewedPrompt(texts) { fallback = texts },
    fallbackPrompt: () => [...fallback, ...pendingContext].join("\n\n"),
    async submit(prompt) {
      const started = options.newSession ? (await run("SessionStart", {}))?.result ?? [] : []
      const reviewed = await review(prompt)
      if ("denied" in reviewed) throw pluginDiagnostics.AGENT_PLUGIN_PROMPT_DENIED({ reasons: reviewed.denied })
      addContext([...started, ...reviewed.context])
    },
    review,
    async beforeTool(call) {
      const result = (await run("PreToolUse", {
        tool_input: call.input ?? null,
        tool_name: call.name,
        tool_profile: await projectPluginToolProfile(call.tool, call.input),
        tool_use_id: call.id,
      }))?.result
      if (result?.decision === "deny") throw pluginDiagnostics.AGENT_PLUGIN_TOOL_DENIED({ reasons: result.reasons.join("\n"), tool: call.name })
    },
    async afterTool(call) {
      const completion = "output" in call
        ? { context: call.context, input: call.input, output: call.output }
        : { context: call.context, error: call.error, input: call.input }
      const result = (await run("PostToolUse", {
        tool_input: call.input ?? null,
        tool_name: call.name,
        tool_profile: await projectPluginToolResultProfile(call.tool, completion),
        tool_result: "output" in call ? call.output ?? null : { error: call.error instanceof Error ? call.error.message : String(call.error) },
        tool_use_id: call.id,
      }))?.result
      addContext(result ?? [])
    },
    async stop() {
      const stopped = await run("Stop", { continuation_active: continuations > 0 })
      if (stopped?.result.decision !== "continue") {
        continuations = 0
        return
      }
      if (continuations === maxContinuations) {
        for (const handler of stopped.handlers) {
          if (handler.outcome.kind === "output") await hooks.report(handler.plugin, { code: "hooks.continuation-limit", message: `The Stop hook asked for more than ${maxContinuations} continuations in a row. The Agent stopped.`, path: ["hooks", "Stop"] })
        }
        return
      }
      continuations++
      addContext(stopped.result.reasons)
      return stopped.result.reasons
    },
  }
}

const reviewedHistory = new WeakMap<object, ModelMessage[]>()
const reminderHistory = new WeakMap<object, { messages: ModelMessage[], tail: number }>()

export function preparePluginReminder(context: object, transcript: object, hasAnswer: boolean) {
  const history = reviewedHistory.get(context)
  if (history) reminderHistory.set(transcript, { messages: history, tail: hasAnswer ? 2 : 1 })
}

export function pluginReminderMessages(transcript: object, messages: ModelMessage[]) {
  const history = reminderHistory.get(transcript)
  return history ? [...history.messages, ...messages.slice(-history.tail)] : messages
}

/** Review the effective messages before steering adds context and wrap tools added by prepareCall. */
export function preparePluginCalls(plugins: Pick<PluginHookTurn, "submit" | "reviewedPrompt">, prepare: unknown, toolSet: AgentToolSet, wrap: (tools: AgentToolSet) => AgentToolSet, context: object, steer: PrepareStepFunction<ToolSet>, {
  initialMessages = [], setup, pendingContext = [],
}: { initialMessages?: ModelMessage[], setup?: () => Promise<void>, pendingContext?: string[] } = {}) {
  const lastUser = initialMessages.findLastIndex(message => message.role === "user")
  const history = initialMessages.slice(0, Math.max(0, lastUser))
  const priorTexts = promptSnapshot(history.slice(0, history.findLastIndex(message => message.role === "assistant") + 1))
  const reviewedInput: { messages?: ModelMessage[] } = {}
  let preparedTexts: ReturnType<typeof promptSnapshot> | undefined
  let reviewedTexts: ReturnType<typeof promptSnapshot> | undefined
  const executors = new Map(Object.entries(toolSet).map(([name, tool]) => [name, tool?.execute]))
  const preparePluginCall = async (input: Record<string, unknown>) => {
    // SAFETY: prepareCall returns the SDK call settings with its step callback and executable tools.
    const call = (typeof prepare === "function" ? await prepare(input) ?? input : input) as {
      messages?: ModelMessage[], prompt?: string | ModelMessage[], prepareStep?: PrepareStepFunction<ToolSet>, tools?: AgentToolSet
    }
    const continuation = reviewedInput.messages !== undefined
    const prepareStep: PrepareStepFunction<ToolSet> = async (step) => {
      const prepared = await call.prepareStep?.(step)
      const messages = prepared?.messages ?? step.messages
      const current = promptSnapshot(messages)
      const changed = changedUserTexts(reviewedTexts ?? priorTexts, current, preparedTexts)
      if (!reviewedTexts || changed.length) await plugins.submit(changed.join("\n\n"))
      if (!reviewedTexts) await setup?.()
      const steered = await steer({ ...step, messages })
      const effective = steered?.messages ?? messages
      pendingContext.length = 0
      preparedTexts = current
      reviewedTexts = promptSnapshot(effective)
      plugins.reviewedPrompt(changedUserTexts(priorTexts, reviewedTexts))
      reviewedInput.messages = effective
      reviewedHistory.set(context, effective)
      return { ...prepared, messages: effective }
    }
    const tools = call.tools
    const replacements = Object.fromEntries(Object.entries(tools ?? {}).filter(([name, tool]) =>
      typeof tool?.execute === "function" && tool.execute !== executors.get(name)))
    return {
      ...call,
      prepareStep,
      ...(tools ? { tools: { ...tools, ...wrap(replacements) } } : {}),
      ...(continuation && call.messages === undefined && call.prompt === undefined ? { messages: input.messages } : {}),
    }
  }
  function completeStep(response: ModelMessage[] = []) {
    if (!reviewedInput.messages || !response.some(message => message.role === "tool")) return
    const extra = pendingContext.map<ModelMessage>(content => ({ role: "user", content }))
    reviewedHistory.set(context, [...reviewedInput.messages, ...response, ...extra])
  }
  return { preparePluginCall, reviewedInput, completeStep }
}

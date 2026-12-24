/*
 * Applies the hooks of loaded plugins in the AI SDK model Driver and in provider Drivers (Agent Plugins specification
 * 1.1.0, sections 7.3.4 to 7.3.8).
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
 *
 * A provider Driver runs a harness such as Codex or Claude Code, so it runs only the events that ViteHub mediates:
 * - Mediated: `SessionStart` and `UserPromptSubmit` before ViteHub sends the prompt or steering text, with their context
 *   in that text; `PreToolUse` and `PostToolUse` around the Agent tools that ViteHub serves to the harness over MCP,
 *   with the `PostToolUse` context in the tool result; `Stop` when a turn completes, as a new turn with the reasons.
 * - Unavailable: `PreToolUse` and `PostToolUse` for the tools of the harness itself, such as its shell and file edits.
 *   ViteHub neither sees nor stops these calls, so `agentPlugins()` reports `AGENT_PLUGIN_HOOKS_UNMEDIATED`.
 * - Native: the harness runs every hook of a plugin that the Driver loads natively (`plugins` of `codexDriver()` or
 *   `claudeCodeDriver()`), so ViteHub runs none of them.
 */
import { agentInvocationControlId } from "./agent-invocation-control.ts"
import { pluginDiagnostics } from "../plugin-diagnostics.ts"
import { projectPluginToolProfile, projectPluginToolResultProfile } from "./plugin-tool-profile.ts"

import type { ModelMessage } from "ai"
import type { Message } from "../messages.ts"
import type { AgentAdapterRunContext, AgentToolExecutionContext } from "../types.ts"
import type { PluginHookEventRun } from "./plugin-hook-runner.ts"
import type { PluginHookEvent, PluginHookInput, PluginReport } from "@vite-hub/internal/agent-plugins"

export interface PluginHooks {
  sessionContext?: (nativePlugins?: readonly string[]) => string[]
  /** Run one event occurrence. `undefined` when no handler runs, which is no opinion. */
  run: <TEvent extends PluginHookEvent>(event: TEvent, fields: Omit<PluginHookInput<TEvent>, "hook_event_name">, signal?: AbortSignal, nativePlugins?: readonly string[]) => Promise<PluginHookEventRun<TEvent> | undefined>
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
  acceptedSteering: (texts: string[]) => void
  fallbackPrompt: () => string
  /** Returns the context for the request, which `addContext` also receives. */
  submit: (prompt: string, resumed?: boolean) => Promise<string[]>
  review: (prompt: string) => Promise<PluginPromptReview>
  beforeTool: (call: PluginToolCall) => Promise<void>
  /** Returns the context for the next step, which `addContext` also receives. */
  afterTool: (call: PluginToolCall & ({ output: unknown } | { error: unknown })) => Promise<string[]>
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

export function submittedPrompt(input: { prompt?: string, messages?: (ModelMessage | Message)[] }) {
  if (!input.messages) return input.prompt ?? ""
  const lastAssistant = input.messages.findLastIndex(message => message.role === "assistant")
  return input.messages.slice(lastAssistant + 1).flatMap(message => {
    if (message.role !== "user") return []
    if ("parts" in message) return [message.parts.flatMap(part => part.type === "text" ? [part.text] : []).join("\n")]
    if (typeof message.content === "string") return [message.content]
    return [message.content.flatMap(part => part.type === "text" ? [part.text] : []).join("\n")]
  }).join("\n\n")
}

/** The `session_id` of the hooks of a run: the chat session, else the Invocation. */
export function pluginHookSessionId(context: Pick<AgentAdapterRunContext, "context" | "runtime">): string {
  return context.context.get("chat.sessionId") ?? agentInvocationControlId(context.runtime) ?? crypto.randomUUID()
}

export interface PluginHookTurnOptions {
  /** Absolute working directory of the Agent. */
  cwd: string
  /** Whether this run starts its session. */
  newSession: boolean
  nativePlugins?: readonly string[]
  sessionId: string
  signal?: AbortSignal
  /** Give text to the next model request. A provider Driver sends the returned context itself. */
  addContext?: (texts: string[]) => void
}

export function openPluginHookTurn(hooks: PluginHooks, options: PluginHookTurnOptions): PluginHookTurn {
  const common = { cwd: options.cwd, session_id: options.sessionId }
  const run = <TEvent extends PluginHookEvent>(event: TEvent, fields: Omit<PluginHookInput<TEvent>, "hook_event_name" | "cwd" | "session_id">) =>
    // SAFETY: `fields` and `common` together are the fields of `event` other than `hook_event_name`.
    hooks.run(event, { ...common, ...fields } as Omit<PluginHookInput<TEvent>, "hook_event_name">, options.signal, options.nativePlugins)
  const fallback: string[] = []
  function addContext(texts: string[]) {
    fallback.push(...texts)
    options.addContext?.(texts)
    return texts
  }
  let continuations = 0
  const review = async (prompt: string): Promise<PluginPromptReview> => {
    const result = (await run("UserPromptSubmit", { prompt }))?.result
    if (result?.decision === "deny") return { denied: result.reasons.join("\n") }
    return { context: result?.additionalContext ?? [] }
  }
  return {
    acceptedSteering(texts) { fallback.push(...texts) },
    fallbackPrompt: () => fallback.join("\n\n"),
    async submit(prompt, resumed = false) {
      const newSession = options.newSession && !resumed
      const start = newSession ? await run("SessionStart", {}) : undefined
      const started = newSession ? hooks.sessionContext?.(options.nativePlugins) ?? start?.result ?? [] : []
      const reviewed = await review(prompt)
      if ("denied" in reviewed) throw pluginDiagnostics.AGENT_PLUGIN_PROMPT_DENIED({ reasons: reviewed.denied })
      fallback.push(prompt)
      return addContext([...started, ...reviewed.context])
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
      return addContext(result ?? [])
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

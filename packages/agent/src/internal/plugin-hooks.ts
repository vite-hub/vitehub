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
import { buildPluginHookInput } from "@vite-hub/internal/agent-plugins"

import { agentDiagnostics } from "../agent-diagnostics.ts"
import { runPluginHookEvent } from "./plugin-hook-runner.ts"
import { openPluginHostSession } from "./plugin-mcp.ts"
import { projectPluginToolProfile, projectPluginToolResultProfile } from "./plugin-tool-profile.ts"

import type { AgentToolExecutionContext } from "../types.ts"
import type { PluginHookEventRun } from "./plugin-hook-runner.ts"
import type { LoadedPlugin } from "./plugin-loader.ts"
import type { PluginHookEvent, PluginHookInput, PluginReport } from "@vite-hub/internal/agent-plugins"

export interface PluginHooks {
  /** Run one event occurrence. `undefined` when no handler runs, which is no opinion. */
  run: <TEvent extends PluginHookEvent>(event: TEvent, fields: Omit<PluginHookInput<TEvent>, "hook_event_name">, signal?: AbortSignal) => Promise<PluginHookEventRun<TEvent> | undefined>
  report: (plugin: string, report: PluginReport) => void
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

/** The hooks of `plugins`, or `undefined` when no plugin has a hook handler. */
export function createPluginHooks(plugins: readonly LoadedPlugin[]): PluginHooks | undefined {
  const byKey = new Map(plugins.filter(plugin => plugin.hooks).map(plugin => [plugin.key, plugin]))
  if (!byKey.size) return
  let host: ReturnType<typeof openPluginHostSession> | undefined
  const report = (plugin: string, entry: PluginReport) => byKey.get(plugin)?.reports.push(entry)
  return {
    async run(event, fields, signal) {
      const targets = [...byKey.values()].flatMap((plugin) => {
        const handlers = Object.hasOwn(plugin.hooks!.hooks, event) ? plugin.hooks!.hooks[event] : undefined
        return handlers?.length ? [{ handlers, plugin }] : []
      })
      const input = buildPluginHookInput(event, fields).value
      if (!targets.length || !input) return
      try {
        host ??= openPluginHostSession(undefined)
        const { path, session } = await host
        const run = await runPluginHookEvent({
          event,
          input,
          plugins: targets.map(({ handlers, plugin }) => ({ dataDir: path(plugin.data), handlers, key: plugin.key, root: path(plugin.root) })),
          session,
          signal,
        })
        for (const handler of run.handlers) {
          if (handler.outcome.kind === "failed" || handler.outcome.kind === "skipped") for (const entry of handler.outcome.reports) report(handler.plugin, entry)
        }
        return run
      }
      catch (error) {
        host = undefined
        const message = `The ${event} hook handlers could not run: ${error instanceof Error ? error.message : String(error)}`
        for (const { plugin } of targets) report(plugin.key, { code: "hooks.invocation-failed", message, path: ["hooks", event] })
      }
    },
    report,
    async close() {
      await (await host?.catch(() => undefined))?.close()
    },
  }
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
  let continuations = 0
  const review = async (prompt: string): Promise<PluginPromptReview> => {
    const result = (await run("UserPromptSubmit", { prompt }))?.result
    if (result?.decision === "deny") return { denied: result.reasons.join("\n") }
    return { context: result?.additionalContext ?? [] }
  }
  return {
    async submit(prompt) {
      const started = options.newSession ? (await run("SessionStart", {}))?.result ?? [] : []
      const reviewed = await review(prompt)
      if ("denied" in reviewed) throw agentDiagnostics.AGENT_PLUGIN_PROMPT_DENIED({ reasons: reviewed.denied })
      options.addContext([...started, ...reviewed.context])
    },
    review,
    async beforeTool(call) {
      const result = (await run("PreToolUse", {
        tool_input: call.input ?? null,
        tool_name: call.name,
        tool_profile: await projectPluginToolProfile(call.tool, call.input),
        tool_use_id: call.id,
      }))?.result
      if (result?.decision === "deny") throw agentDiagnostics.AGENT_PLUGIN_TOOL_DENIED({ reasons: result.reasons.join("\n"), tool: call.name })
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
      options.addContext(result ?? [])
    },
    async stop() {
      const stopped = await run("Stop", { continuation_active: continuations > 0 })
      if (stopped?.result.decision !== "continue") {
        continuations = 0
        return
      }
      if (continuations === maxContinuations) {
        for (const handler of stopped.handlers) {
          if (handler.outcome.kind === "output") hooks.report(handler.plugin, { code: "hooks.continuation-limit", message: `The Stop hook asked for more than ${maxContinuations} continuations in a row. The Agent stopped.`, path: ["hooks", "Stop"] })
        }
        return
      }
      continuations++
      options.addContext(stopped.result.reasons)
      return stopped.result.reasons
    },
  }
}

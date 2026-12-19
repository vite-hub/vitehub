/*
 * Applies the hooks of loaded plugins in the AI SDK model Driver and in provider Drivers (Agent Plugins specification
 * 1.1.0, sections 7.3.4 to 7.3.8).
 *
 * `agentPlugins()` creates one `PluginHooks` for each Invocation whose plugins have hook handlers and closes it with
 * the Invocation. The Driver opens one `PluginHookTurn` for each model run, with one `session_id`: the chat session,
 * else the Invocation. A child Invocation, such as a subagent, runs neither `SessionStart` nor `Stop`.
 * - `submit` runs `SessionStart` once for a new session: when the run has no earlier assistant message and the
 *   provider did not resume a session. Then it runs `UserPromptSubmit` with the text of the current submission. A
 *   denial throws `AGENT_PLUGIN_PROMPT_DENIED` before the first model request, and the next prompt of the session gets
 *   the `SessionStart` context without a second run. Otherwise the context of both reaches that request through
 *   steering. `review` runs `UserPromptSubmit` for input that steers the running turn.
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
 * Reports of failed handlers go to the plugin, and `agentPlugins()` publishes them when the Invocation ends.
 */
import { buildPluginHookInput, pluginHookEvents } from "@vite-hub/internal/agent-plugins"

import { agentDiagnostics } from "../agent-diagnostics.ts"
import { agentInvocationControlId } from "./agent-invocation-control.ts"
import { runPluginHookEvent } from "./plugin-hook-runner.ts"
import { openPluginHostSession } from "./plugin-mcp.ts"
import { projectPluginToolProfile, projectPluginToolResultProfile } from "./plugin-tool-profile.ts"

import type { AgentAdapterRunContext, AgentToolExecutionContext } from "../types.ts"
import type { PluginHookEventRun, PreparedPlugin } from "./plugin-hook-runner.ts"
import type { LoadedPlugin } from "./plugin-loader.ts"
import type { PluginHookEvent, PluginHookHandler, PluginHookInput, PluginReport } from "@vite-hub/internal/agent-plugins"

export interface PluginHooks {
  /** Whether the Invocation is a root Invocation, which runs `SessionStart` and `Stop`. */
  root: boolean
  /** Whether any plugin has a handler registered for `event`. */
  has?: (event: PluginHookEvent) => boolean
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
  /** Returns the context for the request, which `addContext` also receives. */
  submit: (prompt: string, options?: { resumed?: boolean }) => Promise<string[]>
  review: (prompt: string) => Promise<PluginPromptReview>
  beforeTool: (call: PluginToolCall) => Promise<void>
  /** Returns the context for the next step, which `addContext` also receives. */
  afterTool: (call: PluginToolCall & ({ output: unknown } | { error: unknown })) => Promise<string[]>
  stop: () => Promise<string[] | undefined>
}

const maxContinuations = 4
const hooksByInvocation = new WeakMap<object, PluginHooks>()
const sessionStarts = new Map<string, { context: Promise<string[]>, delivered: boolean }>()
const maxSessionStarts = 1000

export function setPluginHooks(invocationContext: object, hooks: PluginHooks): void {
  hooksByInvocation.set(invocationContext, hooks)
}

export function getPluginHooks(invocationContext: object): PluginHooks | undefined {
  return hooksByInvocation.get(invocationContext)
}

/** The hooks of `plugins`, or `undefined` when no plugin has a hook handler. The harness runs those of native plugins. */
export function createPluginHooks(
  plugins: readonly LoadedPlugin[],
  options: { root: boolean, host?: () => ReturnType<typeof openPluginHostSession>, resetHost?: () => void },
): PluginHooks | undefined {
  const byKey = new Map<string, LoadedPlugin>()
  const byEvent = new Map<PluginHookEvent, Array<{ handlers: readonly PluginHookHandler[], plugin: LoadedPlugin }>>()
  for (const plugin of plugins) {
    if (!plugin.hooks || plugin.native?.hooks) continue
    byKey.set(plugin.key, plugin)
    for (const event of pluginHookEvents) {
      const handlers = Object.hasOwn(plugin.hooks.hooks, event) ? plugin.hooks.hooks[event] : undefined
      if (!handlers?.length) continue
      let list = byEvent.get(event)
      if (!list) {
        list = []
        byEvent.set(event, list)
      }
      list.push({ handlers, plugin })
    }
  }
  if (!byEvent.size) return
  let ownedHost: ReturnType<typeof openPluginHostSession> | undefined
  const preparedCache = new Map<string, Promise<PreparedPlugin>>()
  const report = (plugin: string, entry: PluginReport) => byKey.get(plugin)?.reports.push(entry)
  return {
    has: event => byEvent.has(event),
    async run(event, fields, signal) {
      const targets = byEvent.get(event)
      if (!targets?.length) return
      const input = buildPluginHookInput(event, fields).value
      if (!input) return
      try {
        const hostPromise = options.host ? options.host() : (ownedHost ??= openPluginHostSession(undefined))
        const { path, session } = await hostPromise
        const run = await runPluginHookEvent({
          event,
          input,
          plugins: targets.map(({ handlers, plugin }) => ({ dataDir: path(plugin.data), handlers, key: plugin.key, root: path(plugin.root) })),
          prepared: preparedCache,
          session,
          signal,
        })
        for (const handler of run.handlers) {
          if (handler.outcome.kind === "failed" || handler.outcome.kind === "skipped") for (const entry of handler.outcome.reports) report(handler.plugin, entry)
        }
        return run
      }
      catch (error) {
        preparedCache.clear()
        if (options.resetHost) options.resetHost()
        else ownedHost = undefined
        const message = `The ${event} hook handlers could not run: ${error instanceof Error ? error.message : String(error)}`
        for (const { plugin } of targets) report(plugin.key, { code: "hooks.invocation-failed", message, path: ["hooks", event] })
      }
    },
    report,
    root: options.root,
    async close() {
      await (await ownedHost?.catch(() => undefined))?.close()
    },
  }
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
  sessionId: string
  signal?: AbortSignal
  /** Give text to the next model request. A provider Driver sends the returned context itself. */
  addContext?: (texts: string[]) => void
}

export function openPluginHookTurn(hooks: PluginHooks, options: PluginHookTurnOptions): PluginHookTurn {
  const common = { cwd: options.cwd, session_id: options.sessionId }
  const has = (event: PluginHookEvent) => hooks.has ? hooks.has(event) : true
  const run = <TEvent extends PluginHookEvent>(event: TEvent, fields: Omit<PluginHookInput<TEvent>, "hook_event_name" | "cwd" | "session_id">) =>
    // SAFETY: `fields` and `common` together are the fields of `event` other than `hook_event_name`.
    hooks.run(event, { ...common, ...fields } as Omit<PluginHookInput<TEvent>, "hook_event_name">, options.signal)
  let continuations = 0
  const review = async (prompt: string): Promise<PluginPromptReview> => {
    if (!has("UserPromptSubmit")) return { context: [] }
    const result = (await run("UserPromptSubmit", { prompt }))?.result
    if (result?.decision === "deny") return { denied: result.reasons.join("\n") }
    return { context: result?.additionalContext ?? [] }
  }
  const sessionStart = (resumed: boolean) => {
    if (!hooks.root || !options.newSession || resumed || !has("SessionStart")) return
    let state = sessionStarts.get(options.sessionId)
    if (!state) {
      state = { context: run("SessionStart", {}).then(result => result?.result ?? []), delivered: false }
      sessionStarts.set(options.sessionId, state)
      if (sessionStarts.size > maxSessionStarts) sessionStarts.delete(sessionStarts.keys().next().value!)
    }
    return state.delivered ? undefined : state
  }
  return {
    async submit(prompt, submitOptions) {
      const state = sessionStart(submitOptions?.resumed === true)
      const started = await state?.context ?? []
      const reviewed = await review(prompt)
      if ("denied" in reviewed) throw agentDiagnostics.AGENT_PLUGIN_PROMPT_DENIED({ reasons: reviewed.denied })
      if (state) state.delivered = true
      const context = [...started, ...reviewed.context]
      options.addContext?.(context)
      return context
    },
    review,
    async beforeTool(call) {
      if (!has("PreToolUse")) return
      const result = (await run("PreToolUse", {
        tool_input: call.input ?? null,
        tool_name: call.name,
        tool_profile: await projectPluginToolProfile(call.tool, call.input),
        tool_use_id: call.id,
      }))?.result
      if (result?.decision === "deny") throw agentDiagnostics.AGENT_PLUGIN_TOOL_DENIED({ reasons: result.reasons.join("\n"), tool: call.name })
    },
    async afterTool(call) {
      if (!has("PostToolUse")) return []
      const completion = "output" in call
        ? { context: call.context, input: call.input, output: call.output }
        : { context: call.context, error: call.error, input: call.input }
      const result = (await run("PostToolUse", {
        tool_input: call.input ?? null,
        tool_name: call.name,
        tool_profile: await projectPluginToolResultProfile(call.tool, completion),
        tool_result: "output" in call ? call.output ?? null : { error: call.error instanceof Error ? call.error.message : String(call.error) },
        tool_use_id: call.id,
      }))?.result ?? []
      options.addContext?.(result)
      return result
    },
    async stop() {
      if (!hooks.root || !has("Stop")) return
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
      options.addContext?.(stopped.result.reasons)
      return stopped.result.reasons
    },
  }
}

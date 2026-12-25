/*
 * Creates the hook runner for the plugin Capability. Only Agents that load plugins need the host session.
 * All events in an Invocation share that session until the Capability closes it.
 */
import { buildPluginHookInput } from "@vite-hub/internal/agent-plugins"
import { runPluginHookEvent } from "./plugin-hook-runner.ts"
import { openPluginHostSession } from "./plugin-mcp.ts"
import type { PreparedPlugin } from "./plugin-hook-runner.ts"
import type { LoadedPlugin } from "./plugin-loader.ts"
import type { PluginHooks } from "./plugin-hooks.ts"
import type { PluginReport } from "@vite-hub/internal/agent-plugins"

/** The hooks of `plugins`, or `undefined` when no plugin has a hook handler. */
export function createPluginHooks(plugins: readonly LoadedPlugin[], publish: PluginHooks["report"], getHost?: () => ReturnType<typeof openPluginHostSession>): PluginHooks | undefined {
  const byKey = new Map(plugins.filter(plugin => plugin.hooks && !plugin.native).map(plugin => [plugin.key, plugin]))
  if (!byKey.size) return
  const events = new Set([...byKey.values()].flatMap(plugin => Object.entries(plugin.hooks!.hooks).filter(([, handlers]) => handlers.length).map(([event]) => event)))
  const prepared = new Map<string, Promise<PreparedPlugin>>()
  const started = new Map<string, string[]>()
  let host: ReturnType<typeof openPluginHostSession> | undefined
  const report = async (plugin: string, entry: PluginReport) => {
    byKey.get(plugin)?.reports.push(entry)
    await publish(plugin, entry).catch(error => console.warn("[vitehub] Could not update plugin inspection.", error))
  }
  return {
    has: event => events.has(event),
    hasStop: native => [...byKey.values()].some(plugin => !native?.includes(plugin.key) && !!plugin.hooks?.hooks.Stop?.length),
    sessionContext: native => [...byKey.keys()].flatMap(key => native?.includes(key) ? [] : started.get(key) ?? []),
    async run(event, fields, signal, nativePlugins) {
      const targets = [...byKey.values()].flatMap((plugin) => {
        if (nativePlugins?.includes(plugin.key)) return []
        if (event === "SessionStart") {
          if (started.has(plugin.key)) return []
          started.set(plugin.key, [])
        }
        const handlers = Object.hasOwn(plugin.hooks!.hooks, event) ? plugin.hooks!.hooks[event] : undefined
        return handlers?.length ? [{ handlers, plugin }] : []
      })
      if (!targets.length) return
      const { value: input, reports } = buildPluginHookInput(event, fields)
      for (const { plugin } of targets) {
        for (const entry of reports) await report(plugin.key, entry)
      }
      if (!input) return
      try {
        const { path, session } = await (getHost ? getHost() : (host ??= openPluginHostSession(undefined)))
        const run = await runPluginHookEvent({
          event,
          input,
          plugins: targets.map(({ handlers, plugin }) => ({ dataDir: path(plugin.data), handlers, key: plugin.key, root: path(plugin.root) })),
          prepared,
          session,
          signal,
        })
        for (const handler of run.handlers) {
          if (event === "SessionStart" && handler.outcome.kind === "output" && "additional_context" in handler.outcome.output) {
            started.get(handler.plugin)?.push(handler.outcome.output.additional_context)
          }
          if (handler.outcome.kind === "failed" || handler.outcome.kind === "skipped") for (const entry of handler.outcome.reports) await report(handler.plugin, entry)
        }
        return run
      }
      catch (error) {
        prepared.clear()
        host = undefined
        const message = `The ${event} hook handlers could not run: ${error instanceof Error ? error.message : String(error)}`
        for (const { plugin } of targets) await report(plugin.key, { code: "hooks.invocation-failed", message, path: ["hooks", event] })
      }
    },
    report,
    async close() {
      await (await host?.catch(() => undefined))?.close()
    },
  }
}

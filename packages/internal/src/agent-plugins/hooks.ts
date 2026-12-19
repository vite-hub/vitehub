/*
 * Parser for the hooks configuration, `hooks.json` (Agent Plugins specification, sections 7.3.1 and 7.3.2).
 *
 * Hooks exist from specification 1.1.0. A failure of the top-level requirements disables the component: `value` is
 * `undefined`. A member with an unknown event name or without a nonempty array is reported and skipped. An invalid
 * handler is reported and skipped, and the other handlers of the event load. The check of `command` is lexical: a
 * caller that has a filesystem also resolves links with `resolveContainedPath`.
 */
import * as v from "valibot"

import { commandSchema, extensionsSchema, issueReports, readComponentDocument } from "./shared.ts"

import type { AgentPluginsVersion, PluginParseResult, PluginReport } from "./shared.ts"

export const pluginHookEvents = ["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "Stop"] as const

export type PluginHookEvent = (typeof pluginHookEvents)[number]

function isPluginHookEvent(name: string): name is PluginHookEvent {
  return pluginHookEvents.some(event => event === name)
}

const handlerSchema = v.strictObject({
  command: commandSchema,
  args: v.optional(v.array(v.string())),
  extensions: v.optional(extensionsSchema),
})

export type PluginHookHandler = v.InferOutput<typeof handlerSchema>

export interface ParsedPluginHooks {
  specVersion: AgentPluginsVersion
  /** The valid handlers of each valid member, in document order. */
  hooks: Partial<Record<PluginHookEvent, PluginHookHandler[]>>
}

/** Parse the JSON value of `hooks.json` for a plugin whose manifest declares `manifestVersion`. */
export function parsePluginHooks(input: unknown, options: { manifestVersion: AgentPluginsVersion }): PluginParseResult<ParsedPluginHooks> {
  const document = readComponentDocument("hooks", "hooks", input, options.manifestVersion)
  if ("reports" in document) return { value: undefined, reports: document.reports }
  const hooks: ParsedPluginHooks["hooks"] = {}
  const reports: PluginReport[] = []
  for (const [name, member] of Object.entries(document.members)) {
    if (!isPluginHookEvent(name)) {
      reports.push({ code: "hooks.member-invalid", message: `Unknown hook event "${name}".`, path: ["hooks", name] })
      continue
    }
    if (!Array.isArray(member) || member.length === 0) {
      reports.push({ code: "hooks.member-invalid", message: "Expected a nonempty array of handlers.", path: ["hooks", name] })
      continue
    }
    const results = member.map(handler => v.safeParse(handlerSchema, handler))
    hooks[name] = results.flatMap(result => result.success ? [result.output] : [])
    reports.push(...results.flatMap((result, index) => result.success ? [] : issueReports("hooks.handler-invalid", result.issues, ["hooks", name, index])))
  }
  return { value: { specVersion: document.version, hooks }, reports }
}

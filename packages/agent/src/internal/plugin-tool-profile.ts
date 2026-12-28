/*
 * Project a tool call into the `tool_profile` of plugin `PreToolUse` and `PostToolUse` hook input (Agent Plugins
 * specification 1.1.0, sections 7.3.6 and 7.3.7). A non-MCP tool declares its profile in `pluginProfile`, a function
 * property beside `execute`, because AI SDK tools allow only JSON in `metadata`.
 * An MCP tool gets `mcp` from `metadata.originalName`. Any other tool, or a declaration that throws, gives no profile.
 * `buildPluginHookInput` validates the projection and omits a profile whose shape is invalid.
 */
import { isRuntimeRecord } from "./runtime-type.ts"

import type { AgentToolExecutionContext, AgentToolPluginProfile } from "../types.ts"
import type { PluginToolProfile, PluginToolResultProfile } from "@vite-hub/internal/agent-plugins"

/** A completed call: the output returned to the model, or the error that the operation reported. */
export type PluginToolCompletion = { context?: AgentToolExecutionContext, input: unknown } & ({ output: unknown } | { error: unknown })

const fetchFailures = new WeakMap<AgentToolExecutionContext, unknown>()

export function recordPluginFetchFailure(context: AgentToolExecutionContext, error: unknown) {
  fetchFailures.set(context, error)
}

const profilesWithErrorResult = new Set(["file.modify", "file.read", "web.search"])

function declaredProfile(tool: unknown): AgentToolPluginProfile | undefined {
  const profile = isRuntimeRecord(tool) ? tool.pluginProfile : undefined
  // SAFETY: `pluginProfile` is typed as `AgentToolPluginProfile`; the function check guards untyped AI SDK tools.
  if (isRuntimeRecord(profile) && typeof profile.input === "function") return profile as unknown as AgentToolPluginProfile
}

function mcpName(tool: unknown): string | undefined {
  const metadata = isRuntimeRecord(tool) && isRuntimeRecord(tool.metadata) ? tool.metadata : undefined
  return typeof metadata?.mcpServer === "string" && typeof metadata.originalName === "string" ? metadata.originalName : undefined
}

async function projectInput(tool: unknown, input: unknown): Promise<{ input: Record<string, unknown>, name: string, profile?: AgentToolPluginProfile } | undefined> {
  const name = mcpName(tool)
  if (name !== undefined) return { input: { arguments: isRuntimeRecord(input) ? input : {}, name }, name: "mcp" }
  const profile = declaredProfile(tool)
  if (!profile) return
  try {
    const projected = await profile.input(input)
    return projected && { input: projected, name: profile.name, profile }
  }
  catch {
    // A call whose input the tool would reject matches no profile.
  }
}

/** The `tool_profile` of a pending call, or `undefined` when no profile applies. */
export async function projectPluginToolProfile(tool: unknown, input: unknown): Promise<PluginToolProfile | undefined> {
  const projected = await projectInput(tool, input)
  // SAFETY: the owner's declaration gives the input shape of its profile; `buildPluginHookInput` validates it.
  return projected && { input: projected.input, name: projected.name } as PluginToolProfile
}

/** The `tool_profile` of a completed call, or `undefined` when no profile applies or its result cannot be stated. */
export async function projectPluginToolResultProfile(tool: unknown, completion: PluginToolCompletion): Promise<PluginToolResultProfile | undefined> {
  const projected = await projectInput(tool, completion.input)
  if (!projected) return
  let result: Record<string, unknown> | undefined
  if ("error" in completion) {
    const { error } = completion
    if (projected.name === "web.fetch") {
      if (!completion.context || fetchFailures.get(completion.context) !== error) return
      if (!isRuntimeRecord(error) || error.code !== "INTERNAL_R0012" || typeof error.status !== "number" || typeof error.message !== "string") return
      result = { content: [{ text: error.message, type: "text" }], status_code: error.status }
    }
    else {
      if (!profilesWithErrorResult.has(projected.name)) return
      result = { error: error instanceof Error ? error.message : String(error) }
    }
  }
  else if (projected.name === "mcp") {
    result = isRuntimeRecord(completion.output) ? completion.output : undefined
  }
  else {
    try {
      result = await projected.profile?.result?.(completion.output, { context: completion.context, input: completion.input })
    }
    catch {
      // A result the tool cannot state gives no profile; the specification makes the profile optional.
    }
  }
  // SAFETY: as in `projectPluginToolProfile`, `buildPluginHookInput` validates the declared result shape.
  return result && { input: projected.input, name: projected.name, result } as PluginToolResultProfile
}

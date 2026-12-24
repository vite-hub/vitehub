/**
 * Agent tool and workspace agent types.
 * Every type here is type-only. This module does not import `../types.ts`, and it adds no runtime code.
 */
import type { AgentActivity } from "../messages.ts"
import type { StandardSchemaV1, StandardJSONSchemaV1 } from "@standard-schema/spec"
import type { MaybePromise } from "@vite-hub/runtime"
import type { WorkspaceDefinitionInput, WorkspaceMaterializeMode, WorkspaceName } from "@vite-hub/workspace"
import type { JSONSchema7 } from "json-schema"
import type { AgentCapabilityMode } from "./capabilities.ts"

export type AgentToolPolicyDecision = "allow" | "deny" | "require-approval" | "retryable-failure"

export interface AgentToolPolicyContext {
  input?: unknown
  name: string
}

export type AgentToolStandardSchema<T = unknown> = StandardSchemaV1<unknown, T> & StandardJSONSchemaV1<unknown, T>
export type AgentToolSchema<T = unknown> = AgentToolStandardSchema<T> | StandardSchemaV1<unknown, T> | (JSONSchema7 & { "~standard"?: never })

export interface AgentToolExecutionContext {
  abortSignal?: AbortSignal
  toolCallId?: string
}

/** A tool profile of the Agent Plugins specification that a non-MCP tool can declare. MCP tools get `mcp` from their provenance. */
export type AgentToolPluginProfileName = "file.modify" | "file.read" | "shell" | "web.fetch" | "web.search"

/**
 * The portable view of a tool for the `tool_profile` of plugin `PreToolUse` and `PostToolUse` hooks. The tool owner
 * declares it in `pluginProfile`; ViteHub never infers a profile from a tool name.
 */
export interface AgentToolPluginProfile {
  /** The profile `input` of one call, or `undefined` when this call does not match the profile. */
  input: (input: unknown) => MaybePromise<Record<string, unknown> | undefined>
  name: AgentToolPluginProfileName
  /**
   * The profile `result` of one completed call, or `undefined` when it cannot be stated, such as a missing exit code.
   * `context` is the object that `execute` received. Without `result`, `PostToolUse` omits the profile.
   */
  result?: (output: unknown, call: { context?: AgentToolExecutionContext, input: unknown }) => MaybePromise<Record<string, unknown> | undefined>
}

export interface AgentToolDefinition<TInput = unknown, TOutput = unknown> {
  activity?: AgentActivity
  description?: string
  execute?: (input: TInput, context?: AgentToolExecutionContext) => MaybePromise<TOutput>
  /** Iconify icon name for inspection interfaces, for example `i-lucide-database`. The Console includes the Lucide set. */
  icon?: string
  inputSchema?: AgentToolSchema<TInput>
  metadata?: Record<string, unknown>
  name: string
  outputSchema?: AgentToolSchema<TOutput>
  /** The Agent Plugins tool profile of this tool. MCP tools get `mcp` from their provenance and need none. */
  pluginProfile?: AgentToolPluginProfile
  policy?: AgentToolPolicyDecision | ((context: AgentToolPolicyContext) => MaybePromise<AgentToolPolicyDecision>)
  /**
   * What a retry does with a call that an interrupted attempt started and did not finish. The retry is a
   * Workflow retry, or the retry of an inline Chat turn after a restart.
   * `"safe"`: the call runs again. Set it only when a second run with the same input does no harm, such as a read.
   * `"never"`: the call does not run again, and the model gets `AGENT_TOOL_CALL_INTERRUPTED` as its result. Default.
   * Applies when the Invocations journal sets `stepLog`.
   */
  replay?: "safe" | "never"
  /** Short past-tense label for each call in traces, for example `Searched meals`. */
  title?: string
}

export type AgentToolSet = Record<string, AgentToolDefinition>

export interface WorkspaceAgentWorkspaceOptions extends Omit<WorkspaceDefinitionInput, "name"> {
  commit?: boolean | string
  /**
   * Default `materialize` mode for every Source in `sources` that does not set its own, including
   * Sources inherited through `extends`. Sources that Capabilities contribute keep their own mode.
   */
  materialize?: WorkspaceMaterializeMode
  mode?: AgentCapabilityMode
  name?: never
}

export type WorkspaceAgentWorkspaceReference<Name extends WorkspaceName = WorkspaceName> = {
  mode?: AgentCapabilityMode
  name: Name
} & {
  [Key in keyof Omit<WorkspaceAgentWorkspaceOptions, "mode" | "name">]?: never
}

export type WorkspaceAgentWorkspaceConfig<Name extends WorkspaceName = WorkspaceName> =
  | Name
  | WorkspaceAgentWorkspaceReference<Name>
  | WorkspaceAgentWorkspaceOptions

import { registerWorkspace, setWorkspaceRuntimeDefinitions } from "@vite-hub/workspace/runtime"
import { installAgentWorkspaceReset } from "./workspace-reset.ts"

import {
  markWorkspaceAgentDefinitionRegistered,
  workspaceAgentOwnsWorkspaceDefinition,
  workspaceAgentWithSourceRoot,
  workspaceNameFromOptions,
} from "../workspace-agent.ts"

import type { AgentCapabilitiesInput, AgentInvocationContextValues, AgentInvoker, AgentRuntimeConfig } from "../types.ts"
import type { WorkspaceAgentDefinition } from "../workspace-agent.ts"
import type { WorkspaceDefinitionInput, WorkspaceName } from "@vite-hub/workspace"

export { registerWorkspace, setWorkspaceRuntimeRegistry } from "@vite-hub/workspace/runtime"

export function setAgentWorkspaceDefinitions(definitions: Record<string, WorkspaceDefinitionInput>): void {
  setWorkspaceRuntimeDefinitions("vitehub.agent", definitions)
  installAgentWorkspaceReset(() => setWorkspaceRuntimeDefinitions("vitehub.agent", {}))
}

export interface RegisterWorkspaceAgentOptions<Name extends WorkspaceName = WorkspaceName> {
  name?: string
  sourceRootDir?: string
  workspace?: Name
}

export function registerWorkspaceAgent<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  Name extends WorkspaceName = WorkspaceName,
  CALL_OPTIONS = unknown,
  TInvokerProfile extends AgentInvoker = AgentInvoker,
  TContextValues extends object = AgentInvocationContextValues,
  TCapabilities extends AgentCapabilitiesInput<TRuntimeConfig, Name, CALL_OPTIONS> | undefined = AgentCapabilitiesInput<TRuntimeConfig, Name, CALL_OPTIONS> | undefined,
  TOutput = unknown,
  TDataInput = unknown,
  TData = unknown,
  TDriverOutput = TOutput,
  TInterceptOutput = never,
>(
  agent: WorkspaceAgentDefinition<TRuntimeConfig, Name, CALL_OPTIONS, TInvokerProfile, TContextValues, TCapabilities, TOutput, TDataInput, TData, TDriverOutput, TInterceptOutput>,
  options: RegisterWorkspaceAgentOptions<Name> = {},
): WorkspaceAgentDefinition<TRuntimeConfig, Name, CALL_OPTIONS, TInvokerProfile, TContextValues, TCapabilities, TOutput, TDataInput, TData, TDriverOutput, TInterceptOutput> {
  if (!workspaceAgentOwnsWorkspaceDefinition(agent)) return agent
  const sourceRootDir = agent.sourceRootDir ?? options.sourceRootDir
  const registeredAgent = sourceRootDir === undefined ? agent : workspaceAgentWithSourceRoot(agent, sourceRootDir)
  const workspaceName = workspaceNameFromOptions(agent.__vitehubWorkspaceAgentOptions as never, options)
  registerWorkspace(workspaceName, {
    ...registeredAgent,
    sourceRootDir,
  } as never)
  markWorkspaceAgentDefinitionRegistered(agent, workspaceName)
  return agent
}

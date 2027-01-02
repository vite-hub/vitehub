/**
 * Agent inspection metadata types.
 * Every type here is type-only. This module does not import `../types.ts`, and it adds no runtime code.
 */
import type { ExecutionAuthority } from "@vite-hub/runtime"
import type { SandboxToolchain } from "@vite-hub/sandbox"
import type { AgentDriverKind } from "./capabilities.ts"
import type { AgentUIMessageStreamProjection } from "./definition.ts"
import type { CodexReasoningEffort, CodexReasoningSummary } from "./drivers.ts"
import type { AgentDriverCapacityOptions, AgentProviderPermissions } from "./models.ts"
import type { AgentInvoker } from "./runtime.ts"

export interface AgentInspectionFileTreeItem {
  children?: AgentInspectionFileTreeItem[]
  kind: "directory" | "file"
  label?: string
  materialize?: "build" | "startup" | "lazy"
  materialized?: boolean
  materializedAt?: string
  path: string
  source?: string
  status?: "lazy" | "updating" | "ready" | "error"
  updatedAt?: string
}

export interface AgentInspectionToolDefinition {
  category?: string
  commands?: string[]
  description?: string
  icon?: string
  name: string
  preset?: string
  status?: "available" | "disabled"
}

export type AgentInspectionConfigValue = boolean | null | number | string

export type AgentInspectionValue = boolean | null | number | string | AgentInspectionValue[] | {
  [key: string]: AgentInspectionValue
}

export interface AgentInspectionCapabilityMetadata {
  id: string
  metadata?: Record<string, AgentInspectionValue>
}

export interface AgentInspectionModelMetadata {
  dynamic?: boolean
  /** `emulate` when `VITEHUB_MODELS=emulate` sends the model requests to the AI emulator. */
  gateway?: string
  id?: string
  provider?: string
  transport?: string
}

export interface AgentInspectionModelExecutionMetadata {
  callSettings?: Record<string, AgentInspectionConfigValue>
  stepLimit?: number
  workspaceFallback?: {
    enabled?: boolean
    maxToolResults?: number
  }
}

export interface AgentInspectionProviderMetadata {
  credentialProfile?: string
  credentials?: true
  /** Present when driver.cwd runs the provider in an existing directory. The path is not exposed. */
  cwd?: "dynamic" | "static"
  environment?: "dynamic" | "static"
  /** Name of the gateway that receives model requests. */
  gateway?: string
  launch?: "dynamic" | "static"
  model?: string
  permissions: AgentProviderPermissions
  provider?: string
  providerSettings?: string[]
  requirements?: readonly string[]
  reasoningEffort?: CodexReasoningEffort
  reasoningSummary?: CodexReasoningSummary
  sessionStore?: "sqlite"
  toolchain?: SandboxToolchain
}

export interface AgentInspectionDriverMetadata {
  capacity?: Omit<AgentDriverCapacityOptions, "adaptive"> & {
    active: number
    effectiveConcurrency?: number
    lastSampleAt?: number
    pending: number
    reason?: string
  }
  readonly executionAuthority: ExecutionAuthority
  execution?: AgentInspectionModelExecutionMetadata
  kind: AgentDriverKind | "unknown"
  model?: AgentInspectionModelMetadata
  provider?: AgentInspectionProviderMetadata
  /** The machine that runs the Agent, when the Agent Definition names one in `runner`. */
  runner?: string
}

export interface AgentInspectionConfigMetadata {
  /** The Drivers of the Channels that set their own, by Channel id. Their Invocations do not use `driver`. */
  channelDrivers?: Record<string, AgentInspectionDriverMetadata>
  driver: AgentInspectionDriverMetadata
  uiMessageStream?: AgentUIMessageStreamProjection
}

export interface AgentInspectionMetadata {
  capabilities?: AgentInspectionCapabilityMetadata[]
  config?: AgentInspectionConfigMetadata
  files?: AgentInspectionFileTreeItem[]
  instructions?: string[]
  invokerProfiles?: AgentInvoker[]
  name?: string
  tools?: AgentInspectionToolDefinition[]
  version?: string
  warnings?: AgentInspectionWarning[]
}

export interface AgentInspectionWarning {
  id: string
  kind: "instruction-coverage"
  message: string
  primitive: "capability" | "skill" | "source"
  severity: "warning"
}

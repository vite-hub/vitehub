/**
 * Activity, run metadata, telemetry export, capability inspection, and telemetry configuration types.
 * Every type here is type-only. This module does not import `../types.ts`, and it adds no runtime code.
 */
import type { AgentInvocationAnnotationValue } from "../invocations.ts"
import type { OpenTelemetryLogRecordView, OpenTelemetrySpanView, MaybePromise } from "@vite-hub/runtime"
import type { AgentCapabilityMode, AgentDriverKind } from "./capabilities.ts"
import type { AgentInspectionValue } from "./inspection.ts"
import type { AgentRuntimeConfig, ResolvedAgentRuntimeContext } from "./runtime.ts"

export interface AgentScheduleInvocationInput {
  id: string
  kind: "schedule"
  runId?: string
  scheduleId?: string
  scheduledAt: Date
  target?: string
}

export interface AgentActivityLink {
  label: string
  url: string
}

export type AgentActivityStatus = "cancelled" | "completed" | "failed" | "queued" | "running" | "waiting"

export type AgentActivityTaskStatus = "completed" | "in-progress" | "pending"

export type AgentActivityTarget =
  | boolean
  | number
  | string
  | null
  | readonly AgentActivityTarget[]
  | { readonly [key: string]: AgentActivityTarget }

export interface AgentActivityTask {
  status: AgentActivityTaskStatus
  title: string
}

export interface AgentRunActivity {
  links?: readonly AgentActivityLink[]
  runId?: string
  target: AgentActivityTarget
}

export interface AgentRunMetadata<TOrigin extends string = string> {
  activity?: AgentRunActivity
  annotations?: Record<string, AgentInvocationAnnotationValue>
  channelId?: string
  messageId?: string
  origin?: TOrigin
  runId: string
  threadId?: string
}

interface AgentTelemetryExportContextBase<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig> {
  agent: {
    name?: string
    version?: string
  }
  run?: AgentRunMetadata
  runtime: ResolvedAgentRuntimeContext<TRuntimeConfig>
}

export interface AgentTelemetryLogsExportContext<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig> extends AgentTelemetryExportContextBase<TRuntimeConfig> {
  records: readonly OpenTelemetryLogRecordView[]
  signal: "logs"
}

export interface AgentTelemetryTracesExportContext<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig> extends AgentTelemetryExportContextBase<TRuntimeConfig> {
  signal: "traces"
  spans: readonly OpenTelemetrySpanView[]
}

export type AgentTelemetryExportContext<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig> =
  | AgentTelemetryLogsExportContext<TRuntimeConfig>
  | AgentTelemetryTracesExportContext<TRuntimeConfig>

export type AgentTelemetry<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig> = {
  bivarianceHack(context: AgentTelemetryExportContext<TRuntimeConfig>): MaybePromise<void>
}["bivarianceHack"]

export interface AgentTelemetryContentOptions {
  /** Capability inspection state and other free-form content. */
  content?: boolean
  /** Full error messages and stacks. Without it, messages are cut to 500 characters and stacks are dropped. */
  errors?: boolean
  /** User, assistant and tool messages, and run input and output. */
  messages?: boolean
  /** System messages and Agent instructions. */
  systemInstructions?: boolean
  /** Tool definitions in the Agent configuration. */
  tools?: boolean
  /** Tool call input and output. */
  toolCalls?: boolean
  /** @deprecated Use `messages`, `toolCalls` and `content`. */
  inputs?: boolean
  /** @deprecated Use `systemInstructions` and `tools`. */
  instructions?: boolean
  /** @deprecated Use `messages`, `toolCalls` and `content`. */
  outputs?: boolean
}

export interface AgentTelemetryRegistration<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig> {
  /** `true` exports every category. */
  content?: AgentTelemetryContentOptions | boolean
  exporter: AgentTelemetry<TRuntimeConfig>
  /** Export append-only LogRecords while the invocation is still running. */
  live?: boolean
}

export interface AgentCapabilityTelemetryContext {
  metadata: (metadata: Record<string, unknown>) => void
}

export type AgentCapabilityInspectionBinding = { $state: string } | { $item: string }

export type AgentCapabilityInspectionElement = {
  children?: string[]
  repeat?: { statePath: string, key?: string }
} & (
  | { type: "Stack", props: Record<string, never> }
  | { type: "Section", props: { title: string | AgentCapabilityInspectionBinding } }
  | { type: "Text", props: { text: string | AgentCapabilityInspectionBinding } }
  | { type: "KeyValue", props: { label: string | AgentCapabilityInspectionBinding, value: AgentInspectionValue } }
  | { type: "Tools", props: { names?: string[] | AgentCapabilityInspectionBinding, mcpServer?: string | AgentCapabilityInspectionBinding } }
)

/** Read-only JSON Render spec. The inspector owns the component catalog. */
export interface AgentCapabilityInspectionView {
  root: string
  elements: Record<string, AgentCapabilityInspectionElement>
}

export interface AgentCapabilityInspectionDefinition {
  label: string
  view?: AgentCapabilityInspectionView
}

export interface AgentCapabilityInspection extends AgentCapabilityInspectionDefinition {
  truncated?: boolean
  state?: Record<string, AgentInspectionValue>
}

export interface AgentTelemetryCapabilityMetadata {
  id: string
  inspection?: AgentCapabilityInspection
  metadata?: Record<string, AgentInspectionValue>
}

export interface AgentToolInspection {
  /** Capability that registered this tool, when known. */
  capabilityId?: string;
  description?: string
  /** The tool's declared `icon`. Kept when content capture is off. */
  icon?: string
  inputSchema?: AgentInspectionValue
  name: string
  mcp?: { server: string, name: string }
  /** The tool's declared `title`. Kept when content capture is off, like Capability inspection labels. */
  label?: string
  outputSchema?: AgentInspectionValue
}

export interface AgentTelemetryConfiguration {
  agent?: {
    name?: string
    version?: string
  }
  capabilities?: AgentTelemetryCapabilityMetadata[]
  channels?: Array<{
    id: string
    kind: string
  }>
  driver: {
    kind: AgentDriverKind
    model?: {
      /** `emulate` when `VITEHUB_MODELS=emulate` sends the model requests to the AI emulator. */
      gateway?: string
      id?: string
      provider?: string
    }
    provider?: string
  }
  /** Stable SHA-256 of the resolved behavior-relevant configuration. */
  fingerprint?: string
  instructions?: string[]
  runtime: {
    name: string
  }
  tools?: AgentToolInspection[]
  workspace?: {
    mode: AgentCapabilityMode
    name?: string
    /** Retained Workspace head resolved before the Driver starts. */
    revision?: string
    ref?: string
    sources?: Array<string | { id: string, repository?: string }>
  }
}

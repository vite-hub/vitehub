import { ViteHubError } from "@vite-hub/runtime"

import type { ViteHubErrorOptions } from "@vite-hub/runtime"

const workflowErrorMessages = {
  OPENWORKFLOW_BACKEND_CLOSE_FAILED: "OpenWorkflow backend cleanup failed.",
  OPENWORKFLOW_RUNTIME_RESET: "OpenWorkflow runtime was reset while it was being acquired.",
  OPENWORKFLOW_WORKER_FAILED: "OpenWorkflow worker failed to start or run.",
  OPENWORKFLOW_WORKER_STOP_FAILED: "OpenWorkflow worker stop failed.",
  VERCEL_WORKFLOW_SDK_LOAD_FAILED: "Vercel Workflow DevKit load failed. Install the optional workflow peer dependency.",
  WORKFLOW_DEFINITION_NOT_FOUND: "Workflow definition was not found.",
  WORKFLOW_DISABLED: "Workflow is disabled.",
  WORKFLOW_PROVIDER_OPERATION_FAILED: "Workflow provider operation failed.",
} as const

const workflowProviderNames = ["cloudflare", "openworkflow", "vercel"] as const
export type WorkflowErrorCode = keyof typeof workflowErrorMessages
export type WorkflowProviderName = typeof workflowProviderNames[number]

type WorkflowNameDetails = { name?: string }
/** `rejected`: the host answered and refused the call. `unknown`: the call can have reached the host. */
export type WorkflowProviderAcknowledgement = "rejected" | "unknown"
/** What `WORKFLOW_PROVIDER_OPERATION_FAILED` keeps in `error.data` when a Workflow call returns it. */
export type WorkflowProviderFailure = {
  /** `rejected`: the provider answered and refused the call. `unknown`: the call can have reached the provider. */
  acknowledgement?: WorkflowProviderAcknowledgement
  driver: string
  operation: string
  /** The provider error name and the first line of its message, without URLs, file paths, or credentials. */
  reason?: string
  /** The HTTP status of the provider, when it sent one. */
  status?: number
}
type WorkflowProviderOperationDetails = {
  acknowledgement?: WorkflowProviderAcknowledgement
  driver: WorkflowProviderName
  operation: string
  reason?: string
  status?: number
}

export type WorkflowErrorDetails<TCode extends WorkflowErrorCode = WorkflowErrorCode> =
  TCode extends "OPENWORKFLOW_BACKEND_CLOSE_FAILED" | "OPENWORKFLOW_RUNTIME_RESET" | "OPENWORKFLOW_WORKER_FAILED" | "OPENWORKFLOW_WORKER_STOP_FAILED" ? { driver: "openworkflow" }
    : TCode extends "VERCEL_WORKFLOW_SDK_LOAD_FAILED" ? { driver: "vercel" }
      : TCode extends "WORKFLOW_DEFINITION_NOT_FOUND" ? WorkflowNameDetails
        : TCode extends "WORKFLOW_DISABLED" ? Record<string, never>
          : TCode extends "WORKFLOW_PROVIDER_OPERATION_FAILED" ? WorkflowProviderOperationDetails
            : never

type WorkflowErrorOptions<TCode extends WorkflowErrorCode = WorkflowErrorCode> = ViteHubErrorOptions<WorkflowErrorDetails<TCode>> & {
  code: TCode
  details?: WorkflowErrorDetails<TCode>
}

export function createWorkflowError<TCode extends WorkflowErrorCode>(
  options: WorkflowErrorOptions<TCode>,
): ViteHubError<TCode, WorkflowErrorDetails<TCode>> {
  return new ViteHubError(options.code, workflowErrorMessages[options.code], options)
}

export class NonRetryableError extends Error {
  override name = "NonRetryableError"
  readonly isRetryable = false
  readonly fatal = true
}

/** Reads the fields, not the class, so an error from another bundle or realm also matches. */
export function isNonRetryableError(error: unknown): error is Error {
  if (typeof error !== "object" || error === null) return false
  const message: unknown = Reflect.get(error, "message")
  return typeof message === "string"
    && (Reflect.get(error, "isRetryable") === false || Reflect.get(error, "name") === "NonRetryableError")
}

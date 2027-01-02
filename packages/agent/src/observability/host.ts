import { agentDiagnostics } from "../agent-diagnostics.ts"
import { otlp } from "../capabilities/otlp.ts"
import { createAgentEvlog, type AgentEvlogHost } from "../evlog.ts"
import { hostObservability, setHostObservability, setHostRunnerExport } from "../internal/observability-host.ts"
import type { AgentTelemetryContentOptions } from "../types.ts"
import type { AgentInvocations } from "../invocations.ts"
import type { Observability, ObservabilityExporter } from "../observability.ts"

export interface InstallObservabilityOptions {
  service: string
  environment?: string
  maxPending?: number
  exporter?: ObservabilityExporter
  papercuts?: {
    invocations: () => AgentInvocations | Promise<AgentInvocations>
    eventPrefix?: string
    uuidNamespace?: string
    intervalMs?: number
  }
}

/** Create the host instance for `vitehub({ observability })`, attach it to every Agent, and return its Nitro plugin. */
export function installObservability(options: InstallObservabilityOptions): (host: AgentEvlogHost) => void {
  if (hostObservability()) throw agentDiagnostics.AGENT_OBSERVABILITY_INSTALLED()
  const telemetry = createAgentEvlog(options)
  const observability: Observability = {
    capability: telemetry.capability,
    capture: telemetry.capture,
    event: telemetry.event,
    exception: telemetry.exception,
    flush: telemetry.flush,
    status: telemetry.status,
  }
  setHostObservability(observability)
  return (host) => {
    try {
      telemetry.plugin(host, () => {
        if (hostObservability() === observability) setHostObservability(undefined)
      })
    }
    catch (error) {
      if (hostObservability() === observability) setHostObservability(undefined)
      throw error
    }
  }
}

export interface InstallRunnerExportOptions {
  content?: AgentTelemetryContentOptions | boolean
  /** The OTLP base URL of the app, without `/v1/traces`. */
  endpoint: string
}

/** Send the runs of every Agent in a runner build to the app. An Agent with its own `otlp()` Capability keeps that one. */
export function installRunnerExport(options: InstallRunnerExportOptions): void {
  const token = process.env.VITEHUB_OTLP_INGEST_TOKEN?.trim()
  if (!token) {
    console.warn(`[vitehub] VITEHUB_OTLP_INGEST_TOKEN is not set, so the runs of this runner do not go to ${options.endpoint}. Set it to the token of the app, then restart the server.`)
    return
  }
  setHostRunnerExport(otlp({ ...options, headers: { authorization: `Bearer ${token}` } }))
}

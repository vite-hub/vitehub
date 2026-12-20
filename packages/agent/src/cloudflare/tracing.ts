import { getActiveCloudflareEnv } from "@vite-hub/internal/runtime/cloudflare-env"
import type { OpenTelemetrySpanView } from "@vite-hub/runtime"

import { agentDiagnostics } from "../agent-diagnostics.ts"
import { defineCapability } from "../capability-runtime.ts"
import { isRuntimeRecord } from "../internal/runtime-type.ts"
import { otlpTracesRequest } from "../telemetry.ts"
import type { AgentCapabilityDefinition, AgentTelemetryContentOptions } from "../types.ts"

export interface CloudflareTracingOptions {
  /** Name of the `otlp` binding in the Worker config. Defaults to `OTLP`. */
  binding?: string
  /** Defaults to metadata only. See `AgentTelemetryContentOptions`. */
  content?: AgentTelemetryContentOptions | boolean
  /** Stable id of the agent instance. Defaults to the Agent name. */
  agentId?: string
  /** Conversation id. Defaults to the thread id of the run. */
  conversationId?: string
}

interface CloudflareOtlpBinding {
  ingest: (payload: unknown) => Promise<Pick<Response, "ok" | "status">>
}

const ERROR_MESSAGE_LIMIT = 500
const agentOperations = new Set(["chat", "execute_tool", "invoke_agent"])

function isOtlpBinding(value: unknown): value is CloudflareOtlpBinding {
  return isRuntimeRecord(value) && typeof value.ingest === "function"
}

function stringValue(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value)
}

function operationOf(span: OpenTelemetrySpanView): string | undefined {
  if (span.name === "vitehub.run") return "invoke_agent"
  if (span.name.startsWith("agent.approval")) return "execute_tool"
  const operation = span.attributes?.["gen_ai.operation.name"]
  return typeof operation === "string" && agentOperations.has(operation) ? operation : undefined
}

function cloudflareSpans(spans: readonly OpenTelemetrySpanView[], identity: { agentId?: string, agentName?: string, conversationId?: string }): OpenTelemetrySpanView[] {
  const byId = new Map(spans.map(span => [span.spanId, span]))
  const kept = new Set(spans.filter(span => operationOf(span)).map(span => span.spanId))
  const keptParent = (span: OpenTelemetrySpanView): string | undefined => {
    for (let id = span.parentSpanId; id; id = byId.get(id)?.parentSpanId) {
      if (kept.has(id)) return id
    }
  }
  return spans.flatMap((span) => {
    const operation = operationOf(span)
    if (!operation) return []
    const source = span.attributes ?? {}
    const approval = span.name.startsWith("agent.approval")
    const attributes: Record<string, unknown> = Object.fromEntries(Object.entries(source).filter(([key]) => key.startsWith("gen_ai.")))
    attributes["gen_ai.operation.name"] = operation
    if (source["tool.input"] !== undefined) attributes["gen_ai.tool.call.arguments"] = stringValue(source["tool.input"])
    if (source["tool.output"] !== undefined) attributes["gen_ai.tool.call.result"] = stringValue(source["tool.output"])
    if (operation !== "execute_tool") {
      attributes["gen_ai.agent.name"] = identity.agentName
      attributes["gen_ai.agent.id"] = identity.agentId
      attributes["gen_ai.conversation.id"] = identity.conversationId
    }
    const tool = approval ? source["approval.name"] : attributes["gen_ai.tool.name"]
    if (approval && typeof tool === "string") attributes["gen_ai.tool.name"] = tool
    const name = operation === "invoke_agent"
      ? [operation, identity.agentName].filter(Boolean).join(" ")
      : approval ? `tool_approval ${typeof tool === "string" ? tool : ""}`.trim() : span.name
    const { events: _events, ...rest } = span
    return [{
      ...rest,
      attributes: Object.fromEntries(Object.entries(attributes).filter(([, value]) => value !== undefined)),
      name,
      parentSpanId: keptParent(span),
      status: span.status.message ? { ...span.status, message: span.status.message.slice(0, ERROR_MESSAGE_LIMIT) } : span.status,
    }]
  })
}

/**
 * Sends the agent spans of each run to the Cloudflare `otlp` binding, so they show in the Agents tab of the dashboard.
 * Add the binding to the Worker config: `"otlp": { "binding": "OTLP" }`.
 */
export function cloudflareTracing(options: CloudflareTracingOptions = {}): AgentCapabilityDefinition {
  const bindingName = options.binding ?? "OTLP"
  return defineCapability({
    id: "cloudflare-tracing",
    instructionCoverage: false,
    metadata: { binding: bindingName, signals: ["traces"] },
    telemetry: {
      ...(options.content ? { content: options.content } : {}),
      exporter: async (context) => {
        if (context.signal !== "traces") return
        const binding = (context.runtime.cloudflare?.env ?? getActiveCloudflareEnv())?.[bindingName]
        if (!isOtlpBinding(binding)) throw agentDiagnostics.AGENT_CLOUDFLARE_TRACING_BINDING({ binding: bindingName })
        const agentName = context.agent.name
        const spans = cloudflareSpans(context.spans, {
          agentId: options.agentId ?? agentName,
          agentName,
          conversationId: options.conversationId ?? context.run?.threadId,
        })
        if (!spans.length) return
        const response = await binding.ingest(await otlpTracesRequest(spans, { "service.name": agentName || "vitehub-agent" }))
        if (!response.ok) throw agentDiagnostics.AGENT_CLOUDFLARE_TRACING_REJECTED({ status: response.status })
      },
    },
  })
}

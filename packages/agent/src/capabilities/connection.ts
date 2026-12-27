import { agentEnvAccess } from "@vite-hub/env/internal/agent"
import * as v from "valibot"

import { agentInvocationTraceIdContextKey } from "../trace.ts"
import { primitiveHandle } from "./internal.ts"

import type { EnvAccessContext } from "@vite-hub/env/bridge"
import type { AgentCapabilityContext } from "../types.ts"
import { agentDiagnostics } from "../runtime-diagnostics.ts"
import { agentEnvIdentity } from "../internal/env-identity.ts"

export const connectionNameSchema: v.GenericSchema<unknown, string> = v.pipe(v.string(), v.trim(), v.minLength(1))

/** Structural view of the governed client that Connections exposes to server code. */
export interface AgentConnectionClient {
  call: (action: string, input?: unknown, options?: { signal?: AbortSignal }) => Promise<unknown>
  fetch: (input: string | URL, init?: Pick<RequestInit, "headers" | "method" | "redirect" | "signal"> & { body?: string }) => Promise<Response>
}

interface AgentConnectionClientOptions {
  access: EnvAccessContext
  rejectApprovals?: boolean
  invocationId?: string
}

/** Structural view of the Connections runtime that an Agent capability reads. */
export interface AgentConnectionsRuntime {
  client: (name: string, options: AgentConnectionClientOptions) => unknown
  /** The Connection Definition. `mcp({ servers })` reads the provider's `mcp` endpoint from it. */
  definition?: (name: string) => Promise<{ provider: { mcp?: string } }>
  /** The Connection status and the time of its last connect. `mcp({ servers })` reads the status for an `optional` server. */
  inspect?: (name: string) => Promise<{ connectedAt?: Date, status: string }>
  /** Lightweight Connection status and connect timestamp without building action catalogs or loading docs. */
  status?: (name: string) => Promise<{ connectedAt?: Date, status: string }>
}

/** The Connections runtime of the Agent's host. Throws when Connections is not enabled. */
export function agentConnectionsRuntime(context: Pick<AgentCapabilityContext, "capabilities">, name: string, capability: string): AgentConnectionsRuntime {
  const handle = primitiveHandle(context, "connections")
  if (!handle) {
    throw agentDiagnostics.AGENT_R0080({ message: `[vitehub] ${capability}() uses Connection "${name}", so it requires Connections. Set vitehub({ connections: true }).` })
  }
  const primitive = v.safeParse(v.object({ runtime: v.function() }), handle)
  if (!primitive.success) {
    throw agentDiagnostics.AGENT_R0080({ message: `[vitehub] ${capability}() requires the connections primitive to expose runtime().` })
  }
  const rawRuntime = primitive.output.runtime()
  const runtime = v.safeParse(v.looseObject({ client: v.function(), definition: v.optional(v.function()), inspect: v.optional(v.function()), status: v.optional(v.function()) }), rawRuntime)
  if (!runtime.success) {
    throw agentDiagnostics.AGENT_R0080({ message: `[vitehub] ${capability}() requires the Connections runtime to expose client().` })
  }
  // SAFETY: The structural schema checks the runtime methods. Their signatures match the Connections public contract.
  return rawRuntime as AgentConnectionsRuntime
}

/** What a Connection client reads from its caller: the runtime capabilities, the Agent identity, and the Invocation context. */
export type AgentConnectionClientContext = Pick<AgentCapabilityContext, "agentIdentity" | "capabilities"> & {
  context?: Pick<AgentCapabilityContext["context"], "get">
  [agentEnvIdentity]?: { name: string }
}

export function useAgentConnectionClient(context: AgentConnectionClientContext, name: string, capability: string, options: { rejectApprovals?: boolean } = {}): AgentConnectionClient {
  const connectionRuntime = agentConnectionsRuntime(context, name, capability)
  let client: AgentConnectionClient | undefined
  function getClient(): AgentConnectionClient {
    if (client) return client
    const identity = context[agentEnvIdentity] ?? context.agentIdentity
    if (!identity) {
      throw agentDiagnostics.AGENT_R0080({ message: `[vitehub] ${capability}() requires a resolved Agent Definition identity.` })
    }
    const invocationId = optionalString(context.context?.get(agentInvocationTraceIdContextKey))
    const clientOptions: AgentConnectionClientOptions = {
      ...options,
      access: agentEnvAccess(identity, invocationId ? { invocationId } : {}),
      ...(invocationId ? { invocationId } : {}),
    }
    const value: unknown = connectionRuntime.client(name, clientOptions)
    const parsed = v.safeParse(v.object({ call: v.function(), fetch: v.function() }), value)
    if (!parsed.success) {
      throw agentDiagnostics.AGENT_R0080({ message: `[vitehub] ${capability}() requires a Connections client with call() and fetch().` })
    }
    // SAFETY: The structural schema checks the runtime client. Its methods match the Connections public contract.
    client = parsed.output as AgentConnectionClient
    return client
  }
  return {
    call: (...args) => getClient().call(...args),
    fetch: (...args) => getClient().fetch(...args),
  }
}

function optionalString(value: unknown): string | undefined {
  return v.is(v.string(), value) && value ? value : undefined
}

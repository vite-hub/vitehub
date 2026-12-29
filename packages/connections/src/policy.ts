import { envAccessActor, envAccessAgentParents } from "@vite-hub/env/internal/connections"

import * as v from "valibot"

import type { EnvActor } from "@vite-hub/env/bridge"

import { connectionsErrorDiagnostics } from "./error-diagnostics.ts"

import { codeChallenge } from "./internal/oauth-crypto.ts"
import { matchesPattern } from "./catalog.ts"
import { TOOL_APPROVAL_TTL_MS } from "./types.ts"
import type { ConnectionAccessPreset, ConnectionAccessRule, ConnectionDefinition, UseConnectionOptions } from "./types.ts"

export type ConnectionDecision = "allow" | "approve" | "deny"

/** Validate an actor string and map it to an Env Bridge actor. */
export function envActor(actor: string): EnvActor {
  const mapped: EnvActor = actor.startsWith("agent:")
    ? { id: actor.slice(6), kind: "agent" }
    : actor.startsWith("user:")
      ? { id: actor.slice(5), kind: "user" }
      : { id: actor, kind: "service" }
  if (!mapped.id || mapped.id.length > 512 || /[\u0000-\u001f]/.test(mapped.id)) {
    throw connectionsErrorDiagnostics.CONNECTIONS_INVALID_ACTOR({ problem: "id" })
  }
  return mapped
}

/**
 * Check the actor of a decision, such as an approval, a revoke, or a new key. The runtime records it,
 * so it must come from the caller. A JavaScript caller that omits it gets a diagnostic, not a default.
 */
export function decisionActor(actor: unknown): string {
  if (typeof actor !== "string" || !actor) throw connectionsErrorDiagnostics.CONNECTIONS_INVALID_ACTOR({ problem: "missing" })
  envActor(actor)
  return actor
}

/** Resolve the caller. An Agent actor comes only from an Env context that the Agent runtime created. */
export function callerActor(options: Pick<UseConnectionOptions, "access" | "actor">): string {
  if (options.access) {
    const actor = envAccessActor(options.access)
    if (actor.kind !== "agent" || options.actor !== undefined) {
      throw connectionsErrorDiagnostics.CONNECTIONS_INVALID_ACTOR({ problem: "access" })
    }
    return `agent:${actor.id}`
  }
  if (options.actor?.startsWith("agent:")) {
    throw connectionsErrorDiagnostics.CONNECTIONS_INVALID_ACTOR({ problem: "agent" })
  }
  return options.actor ?? "server"
}

/**
 * The registered Agents that the calling Agent extends, nearest first, as `agent:` actors.
 * Only the Agent runtime vouches for them, through the Env access context. Other callers inherit nothing.
 */
export function callerInheritedActors(options: Pick<UseConnectionOptions, "access">): string[] {
  return options.access ? envAccessAgentParents(options.access).map(name => `agent:${name}`) : []
}

function accessRule(access: Readonly<Record<string, ConnectionAccessRule | ConnectionAccessPreset>>, actor: string, inherited: readonly string[] = []): ConnectionAccessRule | ConnectionAccessPreset | undefined {
  const candidates = actor.startsWith("agent:") ? [actor, ...inherited.filter(parent => parent.startsWith("agent:"))] : [actor]
  const match = candidates.find(candidate => Object.hasOwn(access, candidate))
  return match ? access[match] : undefined
}

const mcpMessage = v.object({
  id: v.optional(v.unknown()),
  jsonrpc: v.literal("2.0"),
  method: v.string(),
  params: v.optional(v.object({ name: v.optional(v.string()), arguments: v.optional(v.record(v.string(), v.unknown())) })),
})

export function mcpAccess(definition: ConnectionDefinition, actor: string, inherited: readonly string[] | undefined, method: string, body: string | undefined, kind: "fetch" | "method"): {
  body?: string
  decision?: ConnectionDecision
  tool?: string
  schemaHash?: string
} {
  const rule = definition.access && accessRule(definition.access, actor, inherited)
  if (kind === "method") return rule === "mcp" || rule?.mcpTools ? { decision: "deny" } : {}
  if (rule === "mcp") return { decision: "allow" }
  const tools = rule?.mcpTools
  const other = tools ? { decision: "deny" } as const : {}
  if (method !== "POST" || !body) return other
  let message: unknown
  try {
    // SAFETY: Node 24 supports raw JSON primitives, which the ES2023 types omit.
    const json = JSON as JSON & { rawJSON: (source: string) => unknown }
    let unsafeNumber = false
    message = JSON.parse(body, (_key, value: unknown, context?: { source?: string }) => {
      if (typeof value !== "number") return value
      if (Math.abs(value) > Number.MAX_SAFE_INTEGER) unsafeNumber = true
      return context?.source && context.source !== String(value) ? json.rawJSON(context.source) : value
    })
    if (unsafeNumber) return { decision: "deny" }
  }
  catch {
    return other
  }
  const parsed = v.safeParse(mcpMessage, message)
  if (!parsed.success) return other
  const { method: action, params } = parsed.output
  if (tools && ["initialize", "notifications/initialized", "notifications/cancelled", "ping", "tools/list"].includes(action)) return { body: JSON.stringify(message), decision: "allow" }
  if (action !== "tools/call" || !params?.name) return other
  if (typeof parsed.output.id !== "string" && typeof parsed.output.id !== "number") return { decision: "deny" }
  const tool = params.name
  const checked = { body: JSON.stringify(message), tool }
  if (!tools) return checked
  const permission = Object.hasOwn(tools, tool) && tools[tool]
  if (!permission) return other
  return permission === "allow" ? { ...checked, decision: "allow" } : { ...checked, decision: "approve", schemaHash: permission.approve }
}

export function checkToolDeadline(createdAt: Date, now: () => number) {
  if (now() - createdAt.getTime() >= TOOL_APPROVAL_TTL_MS) throw connectionsErrorDiagnostics.CONNECTIONS_INVALID_APPROVAL({ problem: "tool" })
}

export async function approvalTool(access: ReturnType<typeof mcpAccess>, decision: ConnectionDecision, body: string | undefined, approved: { createdAt: Date, schemaHash?: string, tool?: string } | undefined, now: () => number) {
  const { tool } = access
  const schemaHash = tool && (decision === "approve" || approved)
    ? access.schemaHash ?? await codeChallenge(JSON.stringify({ const: body }))
    : undefined
  if (approved && (tool || approved.tool)) {
    if (tool !== approved.tool || schemaHash !== approved.schemaHash) throw connectionsErrorDiagnostics.CONNECTIONS_INVALID_APPROVAL({ problem: "tool" })
    checkToolDeadline(approved.createdAt, now)
  }
  return { tool, schemaHash }
}

function allowsWrite(rule: ConnectionAccessRule, action: string, highRisk: boolean): boolean {
  const write = rule.write
  if (!write) return false
  if (write === true || write === "approve") return !highRisk && action !== "fetch"
  return write.some(pattern => highRisk || action === "fetch" ? pattern === action : matchesPattern(action, pattern))
}

/**
 * Decide one call. `approved` is set when a stored approval replays the call, so
 * the policy can still deny it but does not ask for approval again. `inherited` lists
 * the `agent:` actors that an Agent actor extends, nearest first. `mcp` is set when the
 * call is a `fetch` of the provider's `mcp` endpoint.
 */
export function decide(input: {
  action: string
  actor: string
  approved?: boolean
  definition: ConnectionDefinition
  highRisk: boolean
  inherited?: readonly string[]
  mcp?: boolean
  write: boolean
}): ConnectionDecision {
  const agent = input.actor.startsWith("agent:")
  const access: Readonly<Record<string, ConnectionAccessRule | ConnectionAccessPreset>> | undefined = input.definition.access
  if (!access) {
    if (!input.write) return "allow"
    if (input.highRisk || input.action === "fetch") return "deny"
    return agent && !input.approved ? "approve" : "allow"
  }
  const rule = accessRule(access, input.actor, input.inherited)
  if (!rule) return "deny"
  if (rule === "mcp") return input.mcp ? "allow" : "deny"
  if (!input.write) return rule.read ? "allow" : "deny"
  if (!allowsWrite(rule, input.action, input.highRisk)) return "deny"
  if (input.approved) return "allow"
  return rule.write === "approve" || (rule.approve ?? agent) ? "approve" : "allow"
}

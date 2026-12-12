import { handleChannelReplayRequest } from "@vite-hub/agent/server/internal"
import { createRuntimeContext } from "@vite-hub/runtime"

import { agentConsole } from "../../console/runtime/server/agent-console.ts"
import { getConsoleAgentCapabilities, getConsoleAgentDefinition } from "../../console/runtime/server/agents.ts"
import { consoleAccessInvoker, readConsoleAccessUser, type ConsoleAccess } from "../../console/runtime/server/access.ts"
import { consoleRequestError } from "../../console/runtime/server/request.ts"

import type { OperationContext } from "@vite-hub/internal/operations"

const maximumReplayItemsPerRequest = 100

/** The input of `channels.replay`: the Agent, then the replay fields of `handleChannelReplayRequest()`. */
export interface ConsoleChannelReplayInput {
  agent: string
  channel: string
  cursor?: string
  describe?: boolean
  dryRun?: boolean
  force?: boolean
  label?: string
  limit?: number
  query?: Record<string, string | string[]>
}

/**
 * Replays Channel history for `vitehub channels replay --url`, or describes its history query with `describe: true`.
 * The Agent must allow Console invocation, as the Console's own Agent invocations do.
 */
export async function replayConsoleChannel(
  { agent: name, ...replay }: ConsoleChannelReplayInput,
  context: Omit<OperationContext, "access"> & { access: ConsoleAccess },
): Promise<unknown> {
  const agent = getConsoleAgentDefinition(name)
  if (!agent) throw consoleRequestError(404, "Channel replay is not available. Enable Console invocation for this Agent.")
  const invoker = consoleAccessInvoker(readConsoleAccessUser(context.access))
  const runtime = createRuntimeContext({
    agentIdentity: { name },
    ...(invoker ? { invoker } : {}),
    capabilities: { ...await getConsoleAgentCapabilities(), console: agentConsole },
    ...(context.request ? { request: context.request } : {}),
    runtime: "unknown" as const,
    runtimeConfig: {},
    waitUntil: context.waitUntil,
  })
  const response = await handleChannelReplayRequest(agent, replay, { ...(invoker ? { invoker } : {}), maxLimit: maximumReplayItemsPerRequest, runtime })
  const body: unknown = await response.json()
  if (response.ok) return body
  const message = Reflect.get(Object(body), "message")
  const code = Reflect.get(Object(body), "code")
  const error = consoleRequestError(response.status, typeof message === "string" ? message : "Channel replay failed.")
  throw typeof code === "string" ? Object.assign(error, { consoleCode: code }) : error
}

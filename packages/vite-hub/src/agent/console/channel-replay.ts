import { handleChannelReplayRequest } from "@vite-hub/agent/server/internal"
import { createRuntimeContext } from "@vite-hub/runtime"

import { agentConsole } from "../../console/runtime/server/agent-console.ts"
import { getConsoleAgentCapabilities, getConsoleAgentDefinition } from "../../console/runtime/server/agents.ts"
import { consoleAccessInvoker, readConsoleAccessUser } from "../../console/runtime/server/access.ts"
import { consoleRequestError } from "../../console/runtime/server/request.ts"

import type { ConsoleOperationContext } from "../../console/runtime/server/operations.ts"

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
  { app }: ConsoleOperationContext,
): Promise<unknown> {
  const agent = getConsoleAgentDefinition(name)
  if (!agent) throw consoleRequestError(404, "Channel replay is not available. Enable Console invocation for this Agent.")
  const invoker = consoleAccessInvoker(readConsoleAccessUser(app.access))
  const runtime = createRuntimeContext({
    agentIdentity: { name },
    ...(invoker ? { invoker } : {}),
    capabilities: { ...await getConsoleAgentCapabilities(), console: agentConsole },
    ...(app.request ? { request: app.request } : {}),
    runtime: "unknown" as const,
    runtimeConfig: {},
    waitUntil: app.waitUntil,
  })
  const response = await handleChannelReplayRequest(agent, replay, { ...(invoker ? { invoker } : {}), maxLimit: maximumReplayItemsPerRequest, runtime })
  const body: unknown = await response.json()
  if (response.ok) return body
  const message = Reflect.get(Object(body), "message")
  const code = Reflect.get(Object(body), "code")
  const error = consoleRequestError(response.status, typeof message === "string" ? message : "Channel replay failed.")
  throw typeof code === "string" ? Object.assign(error, { code, docs: undefined, fix: undefined }) : error
}

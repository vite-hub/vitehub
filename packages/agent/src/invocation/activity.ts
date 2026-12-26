/**
 * The Activity of an Invocation that a Channel shows: its status, summary, tasks and links.
 * Updates go to the Channel in order, one at a time, and an update that repeats the last snapshot is not sent.
 * An Invocation without a Channel Activity gets no Activity.
 * This module does not decide when an Invocation starts or finishes.
 */
import { createBoundedTextAccumulator } from "../internal/bounded-text.ts"
import { isRuntimeRecord } from "../internal/runtime-type.ts"
import { agentErrorMessage } from "../agent-error.ts"
import type { StreamEvent } from "../messages.ts"
import { agentDiagnostics } from "../runtime-diagnostics.ts"
import type { AgentActivityStatus, AgentActivityTask, AgentRuntimeConfig, AgentDefinition, AgentRuntimeContext, AgentActivityUpdate } from "../types.ts"
import { createAgentCallbackContext } from "./runtime-context.ts"

export type ActiveAgentActivity = {
  event(event: StreamEvent): Promise<void>
  update(status: AgentActivityStatus, error?: unknown, summary?: string): Promise<void>
}

function agentActivityTasks(value: unknown): AgentActivityTask[] | undefined {
  if (!isRuntimeRecord(value) || !Array.isArray(value.plan)) return
  return value.plan.flatMap((item) => {
    if (!isRuntimeRecord(item)) return []
    const title = [item.step, item.title, item.description].find(value => typeof value === "string" && value.trim())
    if (typeof title !== "string") return []
    const rawStatus = typeof item.status === "string" ? item.status.replaceAll(/[^a-z]/gi, "").toLowerCase() : "pending"
    const status = rawStatus === "completed" || rawStatus === "complete" || rawStatus === "done"
      ? "completed"
      : rawStatus === "inprogress" || rawStatus === "running" || rawStatus === "active"
        ? "in-progress"
        : "pending"
    return [{ status, title: title.trim() } satisfies AgentActivityTask]
  })
}

export function createActiveAgentActivity<TRuntimeConfig extends AgentRuntimeConfig>(
  definition: AgentDefinition<TRuntimeConfig> | undefined,
  context: AgentRuntimeContext<TRuntimeConfig>,
): ActiveAgentActivity | undefined {
  const run = context.run
  const channel = run?.channelId ? definition?.channels?.[run.channelId] : undefined
  if (!run?.activity || !channel?.activity) return
  const initialStatus: AgentActivityStatus = "queued"
  const initialTasks: AgentActivityTask[] = []
  let state: {
    agentName?: string
    links: AgentActivityUpdate["links"]
    runId: string
    status: AgentActivityStatus
    startedAt?: string
    tasks: AgentActivityTask[]
  } = {
    agentName: definition?.name || context.agentIdentity?.name,
    links: [...run.activity.links || []],
    runId: run.activity.runId || run.runId,
    status: initialStatus,
    tasks: initialTasks,
  }
  let summaryText = createBoundedTextAccumulator(12_000)
  let delivery = Promise.resolve()
  let lastSnapshot: string | undefined
  const pendingInputRequests = new Set<string>()
  const publish = async (status: AgentActivityStatus, error?: unknown, summary?: string) => {
    if (summary) {
      summaryText = createBoundedTextAccumulator(12_000)
      summaryText.append(summary)
    }
    if (status === "running" && !state.startedAt) state.startedAt = new Date().toISOString()
    state = { ...state, status }
    const snapshot = {
      ...state,
      ...(error === undefined ? {} : { error: agentErrorMessage(error) }),
      summary: summaryText.value(),
      tasks: [...state.tasks],
    }
    const fingerprint = JSON.stringify(snapshot)
    if (fingerprint === lastSnapshot) return
    lastSnapshot = fingerprint
    delivery = delivery.catch(() => {}).then(async () => {
      try {
        await channel.activity!.update({
          ...createAgentCallbackContext(context),
          activity: { ...snapshot, updatedAt: new Date().toISOString() },
          channel,
          target: run.activity!.target,
        })
      }
      catch (deliveryError) {
        if (lastSnapshot === fingerprint) lastSnapshot = undefined
        console.error(agentDiagnostics.AGENT_R0423({ message: "[vitehub] Agent activity delivery failed.", cause: deliveryError }))
      }
    })
    try {
      context.waitUntil?.(delivery)
    }
    catch (waitUntilError) {
      console.error(agentDiagnostics.AGENT_R0424({ message: "[vitehub] Agent activity delivery could not be retained.", cause: waitUntilError }))
    }
  }
  return {
    async event(event) {
      if (event.type === "text-delta" && event.phase !== "commentary" && event.role !== "user") {
        summaryText.append(event.text)
        return
      }
      if (event.type === "data-agent-plan") {
        const tasks = agentActivityTasks(event.data)
        if (tasks) state.tasks = tasks
        await publish(state.status === "waiting" ? "waiting" : "running")
        return
      }
      if (event.type === "approval-request") {
        pendingInputRequests.add(`approval:${event.id}`)
        await publish("waiting")
      }
      else if (event.type === "data-agent-input" && isRuntimeRecord(event.data) && event.data.status === "requested") {
        const requestId = typeof event.data.requestId === "string" ? event.data.requestId : undefined
        if (requestId) pendingInputRequests.add(`input:${requestId}`)
        await publish("waiting")
      }
      else if (event.type === "approval-decision") {
        pendingInputRequests.delete(`approval:${event.id}`)
        await publish(pendingInputRequests.size ? "waiting" : "running")
      }
      else if (event.type === "data-agent-input" && isRuntimeRecord(event.data) && event.data.status === "resolved") {
        const requestId = typeof event.data.requestId === "string" ? event.data.requestId : undefined
        if (requestId) pendingInputRequests.delete(`input:${requestId}`)
        await publish(pendingInputRequests.size ? "waiting" : "running")
      }
    },
    update: publish,
  }
}

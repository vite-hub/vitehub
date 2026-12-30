import { invariant } from "@vite-hub/internal/invariant"
import type { AgentInvocationJournal, AgentInvocationRecord, AgentInvocationSummary } from "../invocations.ts"
import type { AgentInput, AgentRuntimeConfig, AgentRuntimeContext } from "../types.ts"

export const gmailRetriesAnnotation = "vitehub.gmail.retries"
export const pendingAgentInvocationAnnotation = "vitehub.invocation.executionPending"

export function isPendingGmailRetry(run: AgentInvocationSummary): boolean {
  return run.status === "pending" && run.annotations?.[pendingAgentInvocationAnnotation] === true && typeof run.annotations[gmailRetriesAnnotation] === "number"
}

export function pendingGmailRetry(annotations: AgentInvocationRecord["annotations"], connectionError = false): Pick<AgentInvocationRecord, "annotations" | "status"> | undefined {
  const retries = annotations?.[gmailRetriesAnnotation]
  if (typeof retries !== "number" || (!connectionError && retries <= 0)) return
  return {
    annotations: { ...annotations, [pendingAgentInvocationAnnotation]: true, [gmailRetriesAnnotation]: connectionError ? retries : retries - 1 },
    status: "pending",
  }
}

export const channelItemRetryFailure: unique symbol = Symbol("channelItemRetryFailure")
export type RetryableChannelItemContext = { [channelItemRetryFailure]?: (error: unknown) => boolean }

export const reservedAgentInvocationJournal: unique symbol = Symbol("reservedAgentInvocationJournal")
export interface ReservedChannelItemJournal<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig> {
  invocations: AgentInput<AgentRuntimeContext<TRuntimeConfig>>["invocations"]
  journal: AgentInvocationJournal<TRuntimeConfig>
}
export type ReservedChannelItemContext<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig> = {
  [reservedAgentInvocationJournal]?: ReservedChannelItemJournal<TRuntimeConfig>
}

type ReserveAgentChannelItem = <TRuntimeConfig extends AgentRuntimeConfig>(
  agent: AgentInput<AgentRuntimeContext<TRuntimeConfig>>,
  context: AgentRuntimeContext<TRuntimeConfig> & RetryableChannelItemContext,
) => Promise<AgentInvocationJournal<TRuntimeConfig> | undefined>

type CheckInlineChannelItem = <TRuntimeConfig extends AgentRuntimeConfig>(
  agent: AgentInput<AgentRuntimeContext<TRuntimeConfig>>,
  context: AgentRuntimeContext<TRuntimeConfig>,
) => boolean

let reserve: ReserveAgentChannelItem | undefined
let checkInline: CheckInlineChannelItem | undefined

/** The root entry installs the reservation when it loads. It uses the Workflow dispatch helpers that only the root has. */
export function installAgentChannelItemReservation(value: ReserveAgentChannelItem, isInline?: CheckInlineChannelItem): void {
  reserve = value
  checkInline = isInline
}

/** Claims the Invocation of one Channel item before a replay runs it. */
export const reserveAgentChannelItem: ReserveAgentChannelItem = async (agent, context) => {
  invariant(reserve, "the @vite-hub/agent root entry installs the reservation callback before a Channel replay runs")
  return await reserve(agent, context)
}

export const isInlineChannelItemReservation: CheckInlineChannelItem = (agent, context) => {
  return checkInline ? checkInline(agent, context) : false
}

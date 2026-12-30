import { isReadableStreamLike, isResponseLike, isRuntimeRecord } from "./runtime-type.ts"
import { defineGrant, type Grant } from "@vite-hub/runtime/internal/grant"

import { agentHttpError, type AgentHttpError } from "../http-error.ts"

import type { UIMessageLike } from "../chat-message-input.ts"
import { acquireLockWith, releaseLockWith, requireAtomicAgentStateLock, type AgentStateCacheMutation } from "./state-lock.ts"
import type { StateAdapter } from "chat"

interface AgentChatPendingApproval {
  id: string
  input?: unknown
  name: string
  toolCallId: string
}

interface AgentChatConsumedApproval extends AgentChatPendingApproval {
  submissionRunId?: string
  approved: boolean
  reason?: string
}

interface AgentChatApprovalCustodyOptions {
  authenticated: boolean
  invokerId: string
  sessionId: string
  state: StateAdapter
  ttlMs?: number
}

interface AgentChatApprovalGrantBinding {
  invokerId: string
  sessionId: string
  tools: ReadonlySet<string>
}

const agentChatApproval = defineGrant("vitehub.agent.chat-approval", (binding: AgentChatApprovalGrantBinding) => binding)

/** Proof that the approval owner read the tools approved in one chat session for one request. */
export type AgentChatApprovalGrant = Grant<"vitehub.agent.chat-approval">

const agentChatApprovalGrantKey: unique symbol = Symbol("vitehub.agent.chat-approval-grant")

const defaultAgentChatApprovalTtlMs = 24 * 60 * 60 * 1000
const agentChatApprovalLockTtlMs = 10_000
const agentChatApprovedResultMissing = "The person approved this tool call, but its result did not reach the chat. The tool may have run."
const agentChatApprovalSupersededReason = "The person sent a new message instead of answering this approval."
const sseFrameDelimiterPattern = /\r?\n\r?\n/

function firstString(...values: unknown[]): string | undefined {
  return values.find((value): value is string => typeof value === "string" && value.length > 0)
}

function isUiMessageStreamResponse(response: Response): boolean {
  return response.headers.get("x-vercel-ai-ui-message-stream") === "v1"
}

function approvalError(statusCode: number, message: string): AgentHttpError {
  return agentHttpError(statusCode, message)
}

function isAgentChatPendingApproval(value: unknown): value is AgentChatPendingApproval {
  return (
    isRuntimeRecord(value) &&
    typeof value.id === "string" &&
    typeof value.name === "string" &&
    typeof value.toolCallId === "string"
  )
}

function isAgentChatConsumedApproval(value: unknown): value is AgentChatConsumedApproval {
  return (
    isRuntimeRecord(value) &&
    typeof value.id === "string" &&
    typeof value.name === "string" &&
    typeof value.toolCallId === "string" &&
    typeof value.approved === "boolean"
  )
}

function agentChatApprovalKey(invokerId: string, sessionId: string, approvalId?: string): string {
  const session = `invoker:${encodeURIComponent(invokerId)}:session:${encodeURIComponent(sessionId)}:approval`
  return approvalId ? `${session}:${encodeURIComponent(approvalId)}` : session
}

function agentChatApprovedToolsKey(invokerId: string, sessionId: string): string {
  return `invoker:${encodeURIComponent(invokerId)}:session:${encodeURIComponent(sessionId)}:eve:approved-tools`
}

function agentChatConsumedApprovalKey(
  invokerId: string,
  sessionId: string,
  approvalId: string,
): string {
  return `${agentChatApprovalKey(invokerId, sessionId, approvalId)}:consumed`
}

function uiApprovalPart(
  part: unknown,
): { approval: Record<string, unknown> & { id: string }; record: Record<string, unknown> } | undefined {
  if (!isRuntimeRecord(part)) return
  const type = part.type
  if (type !== "dynamic-tool" && !(typeof type === "string" && type.startsWith("tool-"))) return
  if (part.state !== "approval-requested" && part.state !== "approval-responded") return
  const approval = part.approval
  if (!isRuntimeRecord(approval) || typeof approval.id !== "string") return
  return { approval: { ...approval, id: approval.id }, record: part }
}

function serverToolType(record: Record<string, unknown>, name: string): string {
  return record.type === "dynamic-tool" ? "dynamic-tool" : `tool-${name}`
}

export function resolveAgentChatApprovalTtl(maximumTtlMs?: number): number {
  return maximumTtlMs !== undefined && Number.isFinite(maximumTtlMs) && maximumTtlMs > 0
    ? Math.min(defaultAgentChatApprovalTtlMs, maximumTtlMs)
    : defaultAgentChatApprovalTtlMs
}

function createAgentChatApprovalGrant(binding: AgentChatApprovalGrantBinding): AgentChatApprovalGrant | undefined {
  return binding.tools.size ? agentChatApproval.issue(binding) : undefined
}

/**
 * Attach a chat approval grant to one request runtime context.
 * The grant stays out of the Invocation context, so it is not persisted or replayed.
 */
export function withAgentChatApprovalGrant<T extends object>(context: T, grant: AgentChatApprovalGrant | undefined): T {
  return grant ? { ...context, [agentChatApprovalGrantKey]: grant } : context
}

/**
 * Read the tools approved for this chat session. Only a grant from `authorize()`
 * that matches the current invoker and chat session counts.
 */
export function agentChatApprovedTools(
  context: { readonly invoker: { id: string }, readonly [agentChatApprovalGrantKey]?: unknown },
  sessionId: unknown,
): ReadonlySet<string> {
  const binding = agentChatApproval.check(context[agentChatApprovalGrantKey])
  return binding && binding.invokerId === context.invoker.id && binding.sessionId === sessionId
    ? new Set(binding.tools)
    : new Set()
}

export function createAgentChatApprovalCustody(options: AgentChatApprovalCustodyOptions) {
  const { authenticated, invokerId, sessionId, state } = options
  const ttlMs = resolveAgentChatApprovalTtl(options.ttlMs)

  async function approvedTools(): Promise<string[]> {
    if (!authenticated) return []
    return (await state.get<string[]>(agentChatApprovedToolsKey(invokerId, sessionId))) ?? []
  }

  function grantFor(tools: string[]): AgentChatApprovalGrant | undefined {
    return createAgentChatApprovalGrant({ invokerId, sessionId, tools: new Set(tools) })
  }

  async function withApprovalLock<T>(
    keys: readonly string[],
    callback: (writes: AgentStateCacheMutation[], values: readonly unknown[]) => Promise<T>,
  ): Promise<T> {
    const atomic = requireAtomicAgentStateLock(state)
    const owner = atomic.forCacheLocks?.() ?? atomic
    const acquired = await acquireLockWith(
      owner,
      `${agentChatApprovalKey(invokerId, sessionId)}:lock`,
      agentChatApprovalLockTtlMs,
      [],
      keys,
    )
    if (!acquired.lock)
      throw approvalError(409, "Agent chat session is already handling an approval response.")
    const lock = acquired.lock
    let lockReleased = false
    try {
      const writes: AgentStateCacheMutation[] = []
      const result = await callback(writes, acquired.values)
      if (writes.length) {
        lockReleased = true
        const released = await releaseLockWith(owner, lock, writes, [])
        if (!released.committed)
          throw approvalError(409, "Agent chat approval lock expired.")
      }
      return result
    } finally {
      if (!lockReleased) await owner.releaseLock(lock)
    }
  }

  async function authorize(
    messages: UIMessageLike[],
    submissionRunId?: string,
  ): Promise<{ grant: AgentChatApprovalGrant | undefined; messages: UIMessageLike[] }> {
    const submitted = messages.flatMap((message, messageIndex) =>
      (message.parts || []).flatMap((part) => {
        const approvalPart = uiApprovalPart(part)
        return approvalPart
          ? [{ ...approvalPart, historical: messageIndex < messages.length - 1 }]
          : []
      }),
    )
    if (!authenticated && submitted.some((part) => part.record.state === "approval-responded")) {
      throw approvalError(400, "Agent chat approval responses require an authenticated invoker.")
    }
    const current = submitted.filter((part) => !part.historical)
    if (current.some((part) => part.record.state === "approval-responded") && current.some((part) => part.record.state === "approval-requested")) {
      throw approvalError(400, "Answer every approval request of the message before you send it.")
    }
    if (!submitted.length) return { grant: grantFor(await approvedTools()), messages }

    const uniqueIds = [...new Set(submitted.map((part) => part.approval.id))]
    const readKeys = [
      ...uniqueIds.map((id) => agentChatApprovalKey(invokerId, sessionId, id)),
      ...uniqueIds.map((id) => agentChatConsumedApprovalKey(invokerId, sessionId, id)),
      ...(authenticated ? [agentChatApprovedToolsKey(invokerId, sessionId)] : []),
    ]

    return await withApprovalLock(readKeys, async (writes, values) => {
      const pending = new Map<string, AgentChatPendingApproval | null>()
      const historical = new Map<string, AgentChatConsumedApproval | undefined>()
      for (let index = 0; index < uniqueIds.length; index++) {
        const id = uniqueIds[index]!
        const pendingValue = values[index]
        pending.set(id, isAgentChatPendingApproval(pendingValue) ? pendingValue : null)
        const consumedValue = values[uniqueIds.length + index]
        historical.set(id, isAgentChatConsumedApproval(consumedValue) ? consumedValue : undefined)
      }
      for (const [id, decision] of historical) {
        if (decision) pending.delete(id)
      }
      const consumed = new Set<string>()
      const newMessageDeniesPendingApprovals = messages.at(-1)?.role === "user"
      const denied = new Map<string, AgentChatPendingApproval>()
      const authorized = messages
        .map((message, messageIndex) => ({
          ...message,
          parts: (message.parts || [])
            .filter((part) => {
              const submittedPart = uiApprovalPart(part)
              if (!submittedPart || messageIndex === messages.length - 1) return true
              const id = submittedPart.approval.id
              return Boolean(pending.get(id) || historical.get(id))
            })
            .map((part) => {
              const submittedPart = uiApprovalPart(part)
              if (!submittedPart) return part
              const id = submittedPart.approval.id
              const historicalDecision = historical.get(id)
              const sameSubmission = submissionRunId && historicalDecision?.submissionRunId === submissionRunId
                && submittedPart.record.state === "approval-responded"
                && submittedPart.approval.approved === historicalDecision.approved
              const request =
                pending.get(id) ??
                (messageIndex < messages.length - 1 || sameSubmission ? historicalDecision : undefined)
              if (!request)
                throw approvalError(
                  400,
                  `Agent chat approval ${JSON.stringify(id)} was not issued by this session.`,
                )
              if (messageIndex < messages.length - 1) {
                const open = pending.get(id)
                if (newMessageDeniesPendingApprovals && open) denied.set(id, open)
                const refusal = denied.has(id)
                  ? { reason: agentChatApprovalSupersededReason }
                  : historicalDecision?.approved === false ? { reason: historicalDecision.reason } : undefined
                if (refusal) {
                  const reason = refusal.reason
                  return {
                    ...submittedPart.record,
                    approval: { approved: false, id, ...(reason ? { reason } : {}) },
                    input: request.input,
                    state: "output-denied",
                    toolCallId: request.toolCallId,
                    toolName: request.name,
                    type: serverToolType(submittedPart.record, request.name),
                  }
                }
                if (historicalDecision && submittedPart.record.state === "approval-responded") {
                  return {
                    ...submittedPart.record,
                    approval: { approved: true, id },
                    errorText: agentChatApprovedResultMissing,
                    input: request.input,
                    state: "output-error",
                    toolCallId: request.toolCallId,
                    toolName: request.name,
                    type: serverToolType(submittedPart.record, request.name),
                  }
                }
              }
              if (submittedPart.record.state === "approval-responded") {
                if (typeof submittedPart.approval.approved !== "boolean") {
                  throw approvalError(
                    400,
                    `Agent chat approval ${JSON.stringify(id)} requires an approved decision.`,
                  )
                }
                if (consumed.has(id))
                  throw approvalError(
                    400,
                    `Agent chat approval ${JSON.stringify(id)} was submitted more than once.`,
                  )
                consumed.add(id)
              }
              return {
                ...submittedPart.record,
                approval: {
                  id,
                  ...(typeof submittedPart.approval.approved === "boolean"
                    ? { approved: historicalDecision?.approved ?? submittedPart.approval.approved }
                    : {}),
                  ...(typeof (historicalDecision?.reason ?? submittedPart.approval.reason) === "string"
                    ? { reason: historicalDecision?.reason ?? submittedPart.approval.reason }
                    : {}),
                },
                input: request.input,
                toolCallId: request.toolCallId,
                toolName: request.name,
                type: serverToolType(submittedPart.record, request.name),
              }
            }),
        }))
        .filter((message) => message.parts.length > 0)

      for (const id of consumed) {
        const request = pending.get(id)
        const decision = submitted.find(
          part => part.approval.id === id && part.record.state === "approval-responded",
        )?.approval
        if (!request || denied.has(id) || typeof decision?.approved !== "boolean") continue
        writes.push({
          type: "set", key: agentChatConsumedApprovalKey(invokerId, sessionId, id), ttlMs,
          value: {
            ...request,
            approved: decision.approved,
            ...(submissionRunId ? { submissionRunId } : {}),
            ...(typeof decision.reason === "string" ? { reason: decision.reason } : {}),
          } satisfies AgentChatConsumedApproval,
        })
      }
      for (const [id, request] of denied) {
        writes.push({
          type: "set", key: agentChatConsumedApprovalKey(invokerId, sessionId, id), ttlMs,
          value: { ...request, approved: false, reason: agentChatApprovalSupersededReason } satisfies AgentChatConsumedApproval,
        })
      }
      const newlyApproved = submitted.flatMap((part) => {
        const id = part.approval.id
        const prior = historical.get(id)
        const request = pending.get(id) ?? (submissionRunId && prior?.submissionRunId === submissionRunId && prior.approved ? prior : undefined)
        return part.record.state === "approval-responded" &&
          part.approval.approved === true &&
          !denied.has(id) &&
          request
          ? [request.name]
          : []
      })
      const rawApprovedTools = authenticated ? values[uniqueIds.length * 2] : undefined
      let persistedApprovedTools = Array.isArray(rawApprovedTools)
        ? rawApprovedTools.filter((tool): tool is string => typeof tool === "string")
        : []
      if (authenticated && newlyApproved.length) {
        persistedApprovedTools = [...new Set([...persistedApprovedTools, ...newlyApproved])]
        writes.push({ type: "set", key: agentChatApprovedToolsKey(invokerId, sessionId), value: persistedApprovedTools, ttlMs })
      }
      for (const id of new Set([...consumed, ...denied.keys()]))
        writes.push({ type: "delete", key: agentChatApprovalKey(invokerId, sessionId, id) })
      return { grant: grantFor(persistedApprovedTools), messages: authorized }
    })
  }

  function observe(result: Response): Response
  function observe<T>(result: ReadableStream<T>): ReadableStream<T>
  function observe(result: unknown): unknown
  function observe(result: unknown): unknown {
    const toolInputs = new Map<string, { input?: unknown; name?: string }>()

    async function observeChunk(value: unknown): Promise<void> {
      if (!isRuntimeRecord(value)) return
      const type = value.type
      const toolCallId = firstString(value.toolCallId, value.id)
      if ((type === "tool-input-available" || type === "tool-call") && toolCallId) {
        toolInputs.set(toolCallId, {
          input: value.input,
          name: firstString(value.toolName, value.name),
        })
      }
      if (type !== "tool-approval-request" || !toolCallId) return
      const id = firstString(value.approvalId, value.id)
      if (!id) return
      const tool = toolInputs.get(toolCallId)
      await state.set(
        agentChatApprovalKey(invokerId, sessionId, id),
        {
          id,
          input: tool?.input ?? value.input,
          name: firstString(value.toolName, tool?.name) || "tool",
          toolCallId,
        } satisfies AgentChatPendingApproval,
        ttlMs,
      )
    }

    function observedStream<T>(
      stream: ReadableStream<T>,
      framed = false,
    ): ReadableStream<T> {
      const reader = stream.getReader()
      const decoder = framed ? new TextDecoder() : undefined
      let pending = ""
      let tail = ""
      return new ReadableStream({
        async pull(controller) {
          try {
            const chunk = await reader.read()
            if (chunk.done) {
              if (decoder) pending += decoder.decode()
              controller.close()
              return
            }
            if (decoder) {
              // SAFETY: UI message stream Responses carry encoded SSE bytes.
              const text = decoder.decode(chunk.value as Uint8Array, { stream: true })
              pending += text
              if (sseFrameDelimiterPattern.test(text) || (tail && sseFrameDelimiterPattern.test(tail + text.slice(0, 3)))) {
                const hasCr = pending.includes("\r")
                if (!pending.includes('"tool-')) {
                  if (!hasCr && pending.endsWith("\n\n")) pending = ""
                  else if (!hasCr) pending = pending.slice(pending.lastIndexOf("\n\n") + 2)
                  else pending = pending.split(sseFrameDelimiterPattern).pop() || ""
                } else {
                  const events = pending.split(sseFrameDelimiterPattern)
                  pending = events.pop() || ""
                  for (const event of events) {
                    if (!event.includes('"tool-')) continue
                    const data = !event.includes("\n") && event.startsWith("data:")
                      ? event.slice(5).trimStart()
                      : event
                          .split(/\r?\n/)
                          .filter((line) => line.startsWith("data:"))
                          .map((line) => line.slice(5).trimStart())
                          .join("\n")
                    if (data && data !== "[DONE]" && data.includes('"tool-')) {
                      try {
                        await observeChunk(JSON.parse(data))
                      } catch (error) {
                        if (!(error instanceof SyntaxError)) throw error
                      }
                    }
                  }
                }
                tail = pending.slice(-3)
              } else {
                tail = text.length >= 3 ? text.slice(-3) : (tail + text).slice(-3)
              }
            } else await observeChunk(chunk.value)
            controller.enqueue(chunk.value)
          } catch (error) {
            controller.error(error)
          }
        },
        async cancel(reason) {
          await reader.cancel(reason)
        },
      })
    }

    if (result instanceof Response || isResponseLike(result)) {
      if (!result.body || !isUiMessageStreamResponse(result)) return result
      const headers = new Headers([...result.headers.entries()])
      headers.delete("content-encoding")
      headers.delete("content-length")
      return new Response(observedStream(result.body, true), {
        headers,
        status: result.status,
        statusText: result.statusText,
      })
    }
    if (!isReadableStreamLike(result)) return result
    return observedStream(result)
  }

  return { authorize, observe }
}

/*
 * Chat HTTP route: the web chat route of an Agent, which streams one reply to an AI SDK UI message request.
 *
 * This module owns:
 * - the public options and context types of the route, and the parse and validation of its body.
 * - the admission, the trusted input fields, and the input mapper of a request.
 * - the resumable chat custody, the approval custody, and the delivery evidence of a request.
 * - the delivery inspection of the route.
 *
 * Callers rely on these invariants:
 * - The route accepts only POST. With `resumable` set, it also accepts GET and DELETE.
 * - The body fields `invoker`, `invokerProfileId`, `meta`, `run`, `session`, `timeout`, and `user` are rejected with
 *   400, unless the route sets `admission.authenticate` with `input.trust`, `admission.context`, or `mapInput`.
 * - When `admission.authenticate` returns `false`, the route returns 401.
 * - A resumable request requires a submission ID of visible ASCII characters.
 * - A response with a run ID carries the Invocation ID header.
 * - When the client stops reading a reply that is not resumable, the run is aborted.
 *
 * This module does not handle Channel webhooks, Chat SDK adapters, or the webhook queue.
 */
import { parseStandardSchema } from "@vite-hub/internal/http-request"
import { streamAgentTrigger } from "../index.ts"
import { chatMessageHookArgs, createChatMessageTriggerInput, resolveChatSessionBaseId, resolveChatSessionId } from "../chat-message-input.ts"
import { createAgentInvocationContextStore } from "../invocation-context.ts"
import { agentInvocationId } from "../invocations.ts"
import { isRuntimeRecord } from "../internal/runtime-type.ts"
import { resolveAgentInvoker, withResolvedAgentInvokerInput } from "../invoker.ts"
import { createAgentUIMessageStreamResponse, isUIMessageStreamResponse, uiMessageStreamFromResponse } from "../stream-output.ts"
import { toHttpErrorResponse, withHttpStatus } from "../http-error.ts"
import { createAgentChatApprovalCustody, resolveAgentChatApprovalTtl, withAgentChatApprovalGrant } from "../internal/chat-approvals.ts"
import { agentChatInvocationIdHeader, agentChatSubmissionIdHeader } from "../internal/routes.ts"
import { createResumableChatCustody } from "../internal/resumable-chat.ts"
import { withParsedAgentMessageMeta } from "../internal/message-meta.ts"
import { captureAgentInboundBody } from "./request-body.ts"
import { sendPreparedResponse } from "@vite-hub/runtime/internal/h3"
import { createRuntimeContext, resolveRuntimeWaitUntil, routeAgentIdentity, runWithRuntimeCloudflareEnv } from "./route-runtime.ts"
import type { AgentRouteRuntimeOptions, ViteAgentRouteRuntimeConfig, ViteAgentRouteRuntimeContext } from "./route-runtime.ts"
import { resolveAgentChannelChatRouteHandlerOptions } from "./route-handlers.ts"
import { createJsonErrorResponse, routeAgentInvocationName } from "./channel-history.ts"
import { agentChannelDeliverySourceValue, openAgentChannelDelivery, readAgentChannelDeliveries, withAgentChannelDelivery } from "../internal/channel-delivery.ts"
import type { AgentChatMessageTriggerInput } from "../chat-trigger.ts"
import type { AgentChatStateResolver, AgentChannelDeliveryInspection, AgentDefinition, AgentInput, AgentRunInput, AgentRunMetadata, MaybePromise } from "../types.ts"
import { createRouteError, createRouteBodyError, isResponseLike, readableStreamFromResult, createRuntimeRequest, randomToken } from "./route-support.ts"
import { channelDeliveryError, recordChannelDeliveryEvidence, settleChannelDeliveryInvocation, withDeliveryInvocationIds, channelDeliveryTerminalType, observeChannelDeliveryStream, observeChannelDeliveryResponse } from "./channel-delivery-evidence.ts"
import { getAgentChatOptions, getChannelChatOptions, resolveChatState } from "./chat-state.ts"
import { withAgentInvokerRunAnnotation } from "./chat-delivery.ts"
import type { UIMessage } from "ai"
import type { AgentChannelDeliveryTracker } from "../internal/channel-delivery.ts"
import type { ResumableChatClaim } from "../internal/resumable-chat.ts"
import { agentDiagnostics, isAgentTypeDiagnostic } from "../agent-diagnostics.ts"

export interface AgentChannelChatRouteRequestOptions extends AgentRouteRuntimeOptions {
  agentName?: string
  state?: AgentChatStateResolver<ViteAgentRouteRuntimeConfig>
  /** The host request context. The generated Nitro route passes its Request, which carries Standard Context. */
  event?: unknown
}

export interface AgentChannelChatRouteHandler {
  (request: Request, options?: AgentChannelChatRouteRequestOptions): Promise<Response>
  deliveries(request: Request, options?: AgentChannelChatRouteRequestOptions & { limit?: number }): Promise<AgentChannelDeliveryInspection[]>
}

export interface AgentChannelChatRouteStandardSchemaResultSuccess<T = unknown> {
  issues?: undefined
  value: T
}

export interface AgentChannelChatRouteStandardSchemaResultFailure {
  issues: readonly unknown[]
}

export interface AgentChannelChatRouteStandardSchemaV1<T = unknown> {
  "~standard": {
    validate: (
      input: unknown,
    ) =>
      | AgentChannelChatRouteStandardSchemaResultSuccess<T>
      | AgentChannelChatRouteStandardSchemaResultFailure
      | Promise<AgentChannelChatRouteStandardSchemaResultSuccess<T> | AgentChannelChatRouteStandardSchemaResultFailure>
  }
}

export interface AgentChannelChatRouteAdmissionContext<TBody extends AgentChannelChatRouteBody = AgentChannelChatRouteBody> {
  agentName: string
  body: TBody
  /**
   * The host request context. On the generated Nitro route, it is the incoming Request, which carries Standard Context:
   * pass it to `getStandardContext()` or `getRuntimeContext()`. `request` is a copy for the Agent.
   */
  event?: unknown
  rawBody: string
  request: Request
}

type AgentChannelChatRouteInputPatch = Omit<Partial<AgentChatMessageTriggerInput>, "run"> & {
  run?: Partial<AgentRunMetadata>
}

export type AgentChannelChatRouteTrustedInputField = "meta" | "session" | "timeout" | "user"

export interface AgentChannelChatRouteContext<
  TBody extends AgentChannelChatRouteBody = AgentChannelChatRouteBody,
  TAuth = unknown,
> extends AgentChannelChatRouteAdmissionContext<TBody> {
  auth: Exclude<TAuth, false>
  input: AgentChatMessageTriggerInput
}

export interface AgentChannelChatRouteMapInputContext<
  TBody extends AgentChannelChatRouteBody = AgentChannelChatRouteBody,
  TAuth = unknown,
> extends AgentChannelChatRouteContext<TBody, TAuth> {}

export interface AgentChannelChatRouteAdmissionOptions<TBody extends AgentChannelChatRouteBody = AgentChannelChatRouteBody, TAuth = unknown> {
  authenticate?: (context: AgentChannelChatRouteAdmissionContext) => MaybePromise<TAuth | false>
  body?: AgentChannelChatRouteStandardSchemaV1<TBody>
  context?: (context: AgentChannelChatRouteContext<TBody, TAuth>) => MaybePromise<AgentChannelChatRouteInputPatch | undefined | void>
}

export interface AgentChannelChatRouteInputOptions {
  trust?: readonly AgentChannelChatRouteTrustedInputField[]
}

export interface AgentChannelChatRouteResumableRequestBody {
  id: string
  messageId?: string
  submissionId?: string
}

export interface AgentChannelChatRouteResumableContext<
  TBody extends AgentChannelChatRouteBody = AgentChannelChatRouteBody,
  TAuth = unknown,
> extends Omit<AgentChannelChatRouteAdmissionContext<TBody>, "body"> {
  auth: Exclude<TAuth, false>
  body: TBody | AgentChannelChatRouteResumableRequestBody
}

export interface AgentChannelChatRouteResumableOptions<
  TBody extends AgentChannelChatRouteBody = AgentChannelChatRouteBody,
  TAuth = unknown,
> {
  owner: (context: AgentChannelChatRouteResumableContext<TBody, TAuth>) => MaybePromise<string>
  /**
   * Where claims and response bytes live. `"shared"` keeps them in the database of the Agent journal, so a client
   * resumes on any instance that reads it. `"process"` keeps them in the route process, so they do not survive process
   * replacement or cross-instance routing.
   */
  scope: "process" | "shared"
  /** How long a finished stream stays resumable, in milliseconds. Defaults to 10 minutes. */
  ttlMs?: number
}

export interface AgentChannelChatRouteHandlerOptions<TBody extends AgentChannelChatRouteBody = AgentChannelChatRouteBody, TAuth = unknown> {
  admission?: AgentChannelChatRouteAdmissionOptions<TBody, TAuth>
  channelId?: string
  input?: AgentChannelChatRouteInputOptions
  mapInput?: (context: AgentChannelChatRouteMapInputContext<TBody, TAuth>) => MaybePromise<AgentChannelChatRouteInputPatch | undefined | void>
  /** Maximum inbound request bytes. Defaults to 1 MiB and cannot exceed 10 MiB. */
  maxBodyBytes?: number
  origin?: string
  resumable?: AgentChannelChatRouteResumableOptions<TBody, TAuth>
}

export type AgentChannelChatRouteBody = {
  id?: string
  invoker?: unknown
  invokerProfileId?: unknown
  messageId?: string
  meta?: unknown
  messages?: unknown
  run?: unknown
  session?: unknown
  submissionId?: string
  timeout?: unknown
  trigger?: string
  triggerHistory?: AgentChatMessageTriggerInput["triggerHistory"]
  user?: unknown
}

function createHttpChatRunMetadata(
  agentName: string,
  body: AgentChannelChatRouteBody,
  messages: UIMessage[],
  options: Pick<AgentChannelChatRouteHandlerOptions, "channelId" | "origin"> = {},
): AgentRunMetadata {
  const chatId = optionalBodyString(body.id, "id") || "default"
  const messageId = optionalBodyString(body.messageId, "messageId") || messages.at(-1)?.id || randomToken()
  const channelId = options.channelId || `http:${agentName}`
  const origin = options.origin || "http"
  return {
    channelId,
    messageId,
    origin,
    runId: globalThis.crypto?.randomUUID?.() || `${origin}-run-${randomToken()}`,
    threadId: `${channelId}:${chatId}`,
  }
}

function parseAgentChannelChatRouteBody(raw: string): { body: AgentChannelChatRouteBody; rawBody: string } {
  if (!raw.trim()) throw createRouteBodyError("Missing agent chat payload.")
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!isRuntimeRecord(parsed) || Array.isArray(parsed)) throw createRouteBodyError("Agent chat payload must be a JSON object.")
    // SAFETY: every named field is optional and consumers validate the string fields before use.
    const body = parsed as AgentChannelChatRouteBody
    return { body, rawBody: raw }
  } catch (error) {
    if (error instanceof Error && "statusCode" in error) throw error
    throw createRouteBodyError("Malformed agent chat payload.")
  }
}

function optionalBodyRecord(value: unknown, label: string): Record<string, unknown> | undefined {
  if (value === undefined) return undefined
  if (!isRuntimeRecord(value)) throw createRouteBodyError(`${label} must be an object when provided.`)
  return { ...value }
}

function optionalBodyString(value: unknown, label: string): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== "string") throw createRouteBodyError(`${label} must be a string when provided.`)
  const trimmed = value.trim()
  return trimmed || undefined
}

function requireChatSubmissionId(value: unknown): string {
  const id = optionalBodyString(value, "submissionId")
  if (!id) throw withHttpStatus(agentDiagnostics.AGENT_RESUMABLE_CHAT_SUBMISSION_ID_MISSING(), 400)
  if (!/^[!-~]+$/.test(id)) throw createRouteBodyError("submissionId must contain only visible ASCII characters without spaces.")
  return id
}

function validateAgentChannelChatRouteBody(body: AgentChannelChatRouteBody): AgentChannelChatRouteBody & { messages: UIMessage[] } {
  optionalBodyString(body.id, "id")
  optionalBodyString(body.messageId, "messageId")
  optionalBodyString(body.trigger, "trigger")
  if (!Array.isArray(body.messages)) {
    throw createRouteBodyError("Agent chat payload requires a messages array.")
  }
  if (!body.messages.length) {
    throw createRouteBodyError("Agent chat payload requires at least one message.")
  }
  for (const [index, message] of body.messages.entries()) {
    if (!isRuntimeRecord(message) || Array.isArray(message)) {
      throw createRouteBodyError(`Agent chat payload message ${index + 1} must be an object.`)
    }
    if (message.role !== "user" && message.role !== "assistant") {
      throw createRouteBodyError(`Agent chat payload message ${index + 1} role must be "user" or "assistant".`)
    }
  }
  // SAFETY: The surrounding route guards establish this record shape before the value crosses the internal boundary.
  return body as AgentChannelChatRouteBody & { messages: UIMessage[] }
}

async function parseAgentChannelChatRouteAdmissionBody<TBody extends AgentChannelChatRouteBody>(
  body: AgentChannelChatRouteBody,
  schema: AgentChannelChatRouteStandardSchemaV1<TBody> | undefined,
): Promise<TBody> {
  const validatedBody = validateAgentChannelChatRouteBody(body)
  // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
  if (!schema) return validatedBody as TBody
  try {
    return await parseStandardSchema(schema, validatedBody, "agent chat route body")
  } catch (error) {
    throw createRouteBodyError(error instanceof Error ? error.message : "Invalid agent chat route body.")
  }
}

function agentChannelChatRouteInput(
  body: AgentChannelChatRouteBody,
  agentName: string,
  allowTrustedInput = false,
  options: Pick<AgentChannelChatRouteHandlerOptions, "channelId" | "origin"> = {},
): AgentChatMessageTriggerInput {
  const { messages } = validateAgentChannelChatRouteBody(body)
  if (
    !allowTrustedInput &&
    ("invoker" in body || "invokerProfileId" in body || "meta" in body || "run" in body || "session" in body || "timeout" in body || "user" in body)
  ) {
    throw createRouteBodyError("Agent chat route identity must be derived server-side with defineAgent({ invoker }).")
  }
  return {
    messages,
    run: createHttpChatRunMetadata(agentName, body, messages, options),
    ...(body.triggerHistory !== undefined ? { triggerHistory: body.triggerHistory } : {}),
  }
}

function trustAgentChannelChatRouteInput(
  body: AgentChannelChatRouteBody,
  options: AgentChannelChatRouteInputOptions | undefined,
): AgentChannelChatRouteInputPatch | undefined {
  if (!options?.trust?.length) return undefined
  const patch: AgentChannelChatRouteInputPatch = {}
  for (const field of options.trust) {
    if (field === "meta" && body.meta !== undefined) patch.meta = optionalBodyRecord(body.meta, "meta")
    else if (field === "session" && body.session !== undefined)
      // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
      patch.session = optionalBodyRecord(body.session, "session") as AgentChatMessageTriggerInput["session"]
    else if (field === "timeout" && typeof body.timeout === "number" && Number.isFinite(body.timeout) && body.timeout > 0) patch.timeout = body.timeout
    else if (field === "user" && body.user !== undefined) patch.user = optionalBodyRecord(body.user, "user")
  }
  return Object.keys(patch).length ? patch : undefined
}

function mergeAgentChannelChatRouteInput(
  input: AgentChatMessageTriggerInput,
  patch: AgentChannelChatRouteInputPatch | undefined | void,
): AgentChatMessageTriggerInput {
  if (patch === undefined) return input
  if (!isRuntimeRecord(patch)) throw createRouteBodyError("Agent chat route input mapper must return an object.")
  const { run, session, ...rest } = patch
  return {
    ...input,
    ...rest,
    // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
    ...(run ? { run: { ...input.run, ...run } as AgentRunMetadata } : {}),
    ...(session ? { session: { ...input.session, ...session } } : {}),
  }
}

/** The `errorText` of an AI SDK UI message `error` part. */
function uiMessageErrorText(part: unknown): string | undefined {
  if (!isRuntimeRecord(part) || part.type !== "error") return
  return typeof part.errorText === "string" ? part.errorText : "Agent stream failed."
}

async function toAgentChatFetchResponse(result: unknown, delivery: AgentChannelDeliveryTracker, runId?: string): Promise<Response> {
  const response = result instanceof Response || isResponseLike(result) ? result : undefined
  if (response && !isUIMessageStreamResponse(response)) return await observeChannelDeliveryResponse(response, delivery, runId)
  // Encode the parts again. The encoder ends a failed stream with an error frame and `[DONE]`, so the response ends.
  const headers = new Headers(response?.headers)
  headers.delete("content-encoding")
  headers.delete("content-length")
  const parts = response ? uiMessageStreamFromResponse(response) : readableStreamFromResult(result)
  return createAgentUIMessageStreamResponse({
    headers,
    status: response?.status,
    statusText: response?.statusText,
    stream: observeChannelDeliveryStream(parts, delivery, channelDeliveryTerminalType(response ?? { ok: true, status: 200 }), runId, uiMessageErrorText),
  })
}

function withAgentChatInvocationId(response: Response, invocationId: string): Response {
  const headers = new Headers(response.headers)
  headers.set(agentChatInvocationIdHeader, invocationId)
  headers.delete("content-length")
  return new Response(response.body, {
    headers,
    status: response.status,
    statusText: response.statusText,
  })
}

function agentChatSessionBoundaryKey(invokerId: string, sessionId: string, manualId: string): string {
  return `invoker:${encodeURIComponent(invokerId)}:session:${encodeURIComponent(sessionId)}:manual:${encodeURIComponent(manualId)}:boundary`
}

function agentChatFetchErrorResponse(error: unknown): Response {
  const response = toHttpErrorResponse(error)
  if (response) return response
  return toHttpErrorResponse(error, isAgentTypeDiagnostic(error) ? 400 : 500)!
}

function cancelChatRunWithClient(request: Request): { signal: AbortSignal, track(response: Response): Response } {
  const run = new AbortController()
  let settled = false
  const cancel = (reason: unknown) => {
    if (settled) return
    settled = true
    request.signal.removeEventListener("abort", onRequestAbort)
    run.abort(reason ?? new DOMException("The web chat client stopped reading the reply.", "AbortError"))
  }
  const onRequestAbort = () => cancel(request.signal.reason)
  if (request.signal.aborted) onRequestAbort()
  else request.signal.addEventListener("abort", onRequestAbort, { once: true })
  const finish = () => {
    settled = true
    request.signal.removeEventListener("abort", onRequestAbort)
  }
  return {
    signal: run.signal,
    track(response) {
      if (!response.body) {
        finish()
        return response
      }
      const reader = response.body.getReader()
      return new Response(new ReadableStream<Uint8Array>({
        async pull(controller) {
          try {
            const chunk = await reader.read()
            if (!chunk.done) return controller.enqueue(chunk.value)
            finish()
            controller.close()
          }
          catch (error) {
            finish()
            controller.error(error)
          }
        },
        async cancel(reason) {
          cancel(reason)
          await reader.cancel(reason).catch(() => undefined)
        },
      }), {
        headers: response.headers,
        status: response.status,
        statusText: response.statusText,
      })
    },
  }
}

export function createChannelChatRouteHandler(
  agent: AgentInput<ViteAgentRouteRuntimeContext>,
  options: AgentChannelChatRouteHandlerOptions = {},
): AgentChannelChatRouteHandler {
  const routeOptions = resolveAgentChannelChatRouteHandlerOptions(agent, options)
  const processResumable = routeOptions.resumable?.scope === "process"
  const resumableCustody = routeOptions.resumable
    ? createResumableChatCustody<AgentChannelChatRouteResumableContext>(routeOptions.resumable, {
        journal: () => isRuntimeRecord(agent) ? agent.invocations : undefined,
      })
    : undefined
  const respond = async (request: Request, handlerOptions: AgentChannelChatRouteRequestOptions = {}): Promise<Response> => {
    if (request.method !== "POST" && (!resumableCustody || (request.method !== "GET" && request.method !== "DELETE"))) {
      return createJsonErrorResponse(405, "Agent chat route only accepts POST requests.")
    }

    let delivery: AgentChannelDeliveryTracker | undefined
    let resumableClaim: ResumableChatClaim | undefined
    try {
      if (request.method !== "POST") {
        const searchParams = new URL(request.url).searchParams
        const id = optionalBodyString(searchParams.get("id") || undefined, "id")
        if (!id) throw createRouteBodyError("Resumable agent chat requires an id query parameter.")
        const submissionId = optionalBodyString(searchParams.get("submissionId") || undefined, "submissionId")
        const body = { id, ...(submissionId ? { submissionId } : {}) }
        const agentIdentity = routeAgentIdentity(handlerOptions)
        const agentName = agentIdentity?.name || "agent"
        const auth = await routeOptions.admission?.authenticate?.({
          agentName,
          body,
          event: handlerOptions.event,
          rawBody: "",
          request,
        })
        if (auth === false) throw createRouteError(401, "Agent chat route request was not admitted.")
        const session = await resumableCustody!.session(
          {
            agentName,
            // SAFETY: false is rejected immediately above.
            auth: auth as never,
            body,
            event: handlerOptions.event,
            rawBody: "",
            request,
          },
          {
            agentName,
            channelId: routeOptions.channelId || "http",
            chatId: id,
          },
        )
        if (request.method === "DELETE") {
          await session.stop(requireChatSubmissionId(submissionId))
          return new Response(null, { status: 204 })
        }
        return await session.latest() || new Response(null, { status: 204 })
      }
      const captured = await captureAgentInboundBody(request, handlerOptions.maxBodyBytes ?? routeOptions.maxBodyBytes)
      request = captured.request
      const parsed = parseAgentChannelChatRouteBody(captured.text)
      const agentIdentity = routeAgentIdentity(handlerOptions)
      const agentName = agentIdentity?.name || "agent"
      const auth = await routeOptions.admission?.authenticate?.({
        agentName,
        body: parsed.body,
        event: handlerOptions.event,
        rawBody: parsed.rawBody,
        request,
      })
      if (auth === false) throw createRouteError(401, "Agent chat route request was not admitted.")
      const body = await parseAgentChannelChatRouteAdmissionBody(parsed.body, routeOptions.admission?.body)
      const submissionId = resumableCustody
        ? requireChatSubmissionId(request.headers.get(agentChatSubmissionIdHeader) ?? parsed.body.submissionId)
        : undefined
      let context = createRuntimeContext(
        createRuntimeRequest(request, captured.bytes),
        undefined,
        await resolveRuntimeWaitUntil(handlerOptions.waitUntil),
        handlerOptions.cloudflare,
        handlerOptions.runtime,
        handlerOptions.capabilities,
        agentIdentity,
      )
      const trustInput = Boolean(routeOptions.admission?.authenticate && routeOptions.input?.trust?.length)
      const baseInput = agentChannelChatRouteInput(
        body,
        agentName,
        Boolean(trustInput || routeOptions.admission?.context || routeOptions.mapInput),
        routeOptions,
      )
      const trustedInput = mergeAgentChannelChatRouteInput(baseInput, trustInput ? trustAgentChannelChatRouteInput(body, routeOptions.input) : undefined)
      const resumableMessageId = trustedInput.run?.messageId
      const currentMessage = structuredClone(chatMessageHookArgs(baseInput.messages.at(-1)))
      const inputContext = {
        agentName,
        // SAFETY: The route normalized this value for an internal boundary whose generic signature cannot express the narrowed variant.
        auth: auth as never,
        body,
        event: handlerOptions.event,
        input: trustedInput,
        rawBody: parsed.rawBody,
        request,
      }
      const resumableSession = resumableCustody
        ? await resumableCustody.session(inputContext, {
            agentName,
            channelId: routeOptions.channelId || "http",
            chatId: optionalBodyString(body.id, "id") || "default",
          })
        : undefined
      if (processResumable && resumableSession && submissionId) {
        const claim = await resumableSession.claim(submissionId)
        if (claim.kind === "existing") return await claim.response
        resumableClaim = claim
      }
      const admittedInput = mergeAgentChannelChatRouteInput(trustedInput, await routeOptions.admission?.context?.(inputContext))
      let triggerInput = mergeAgentChannelChatRouteInput(admittedInput, await routeOptions.mapInput?.({ ...inputContext, input: admittedInput }))
      if (processResumable) resumableClaim?.signal?.throwIfAborted()
      triggerInput = { ...triggerInput, currentMessage }
      const runCancellation = resumableSession ? undefined : cancelChatRunWithClient(request)
      if (runCancellation) {
        triggerInput = {
          ...triggerInput,
          abortSignal: triggerInput.abortSignal ? AbortSignal.any([triggerInput.abortSignal, runCancellation.signal]) : runCancellation.signal,
        }
      }
      if (resumableSession && submissionId && !resumableClaim) {
        const claim = await resumableSession.claim(submissionId)
        if (claim.kind === "existing") return await claim.response
        resumableClaim = claim
      }
      if (resumableClaim?.signal) {
        triggerInput = {
          ...triggerInput,
          abortSignal: triggerInput.abortSignal ? AbortSignal.any([triggerInput.abortSignal, resumableClaim.signal]) : resumableClaim.signal,
        }
      }
      const chatOptions = getChannelChatOptions(agent, routeOptions.channelId, getAgentChatOptions(agent)) || {}
      let invokerInput: AgentRunInput
      try {
        invokerInput = await withParsedAgentMessageMeta(
          // SAFETY: generated chat routes provide the runtime config represented by ViteAgentRouteRuntimeConfig.
          agent as AgentDefinition<ViteAgentRouteRuntimeConfig> | undefined,
          createChatMessageTriggerInput(chatOptions, triggerInput).input,
          triggerInput.run,
        )
      } catch (error) {
        if (error instanceof Error && error.message.startsWith("[vitehub] Invalid agent channel metadata:")) {
          throw createRouteBodyError(error.message)
        }
        throw error
      }
      const invoker = await resolveAgentInvoker(
        // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
        (agent as AgentDefinition<ViteAgentRouteRuntimeConfig> | undefined)?.invoker,
        // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
        context,
        createAgentInvocationContextStore(invokerInput.context),
        invokerInput,
        triggerInput.run,
      )
      // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
      triggerInput = withAgentInvokerRunAnnotation(withResolvedAgentInvokerInput({
        ...triggerInput,
        context: invokerInput.context,
        invoker,
        ...(typeof invokerInput.context?.channel === "object" && invokerInput.context?.channel !== null && typeof invokerInput.context.channel.meta === "object" && invokerInput.context.channel.meta !== null
          ? { meta: invokerInput.context.channel.meta }
          : {}),
      } as never, invoker) as AgentChatMessageTriggerInput, invoker)
      const sessionId = triggerInput.run?.threadId ?? triggerInput.run?.runId
      let selectedSessionId = resolveChatSessionId(triggerInput.messages, chatOptions.sessions, triggerInput.session)
      const registration = {
        channelId: routeOptions.channelId || "http",
        id: routeOptions.channelId || "http",
        provider: routeOptions.origin || "http",
      }
      const { state } = await resolveChatState(chatOptions, context, registration, handlerOptions)
      await state.connect()
      delivery = await openAgentChannelDelivery(state, {
        agentName,
        channelId: registration.channelId,
        provider: registration.provider,
        scope: `chat:${agentName}:${registration.provider}:${encodeURIComponent(invoker.id)}:${sessionId || "default"}`,
        sourceId: agentChannelDeliverySourceValue(body.messageId) || agentChannelDeliverySourceValue(triggerInput.run?.messageId) || randomToken(),
      })
      context = withAgentChannelDelivery(context, delivery)
      const sessionOptions = chatOptions.sessions
      let approvalTtlMs = resolveAgentChatApprovalTtl()
      const manualSessions =
        sessionOptions === true ||
        Boolean(
          sessionOptions &&
          (sessionOptions.strategy === "manual" || sessionOptions.strategy === "hybrid" || (!sessionOptions.strategy && !sessionOptions.idleTimeoutMs)),
        )
      if (sessionId && manualSessions) {
        const manualId = resolveChatSessionBaseId(triggerInput.messages, chatOptions.sessions, triggerInput.session) || "default"
        const boundaryKey = agentChatSessionBoundaryKey(invoker.id, sessionId, manualId)
        approvalTtlMs = resolveAgentChatApprovalTtl(
          sessionOptions && sessionOptions !== true && sessionOptions.strategy === "hybrid" ? sessionOptions.idleTimeoutMs : undefined,
        )
        if (triggerInput.session?.action === "new") {
          selectedSessionId = `${manualId}:manual:${randomToken()}`
        } else {
          selectedSessionId = (await state.get<string>(boundaryKey)) || selectedSessionId
        }
        if (selectedSessionId) await state.set(boundaryKey, selectedSessionId, approvalTtlMs)
      }
      const approvalSessionId = sessionId && selectedSessionId ? `${sessionId}:chat-session:${selectedSessionId}` : sessionId
      if (approvalSessionId) {
        triggerInput = {
          ...triggerInput,
          context: {
            ...triggerInput.context,
            "chat.sessionId": approvalSessionId,
          },
        }
      }
      const approvalCustody = approvalSessionId
        ? createAgentChatApprovalCustody({
            authenticated: invoker.kind !== "anonymous",
            invokerId: invoker.id,
            sessionId: approvalSessionId,
            state,
            ttlMs: approvalTtlMs,
          })
        : undefined
      if (approvalCustody) {
        const authorized = await approvalCustody.authorize(triggerInput.messages)
        // The grant rides on this request's runtime context, not on the Invocation context that hooks can write.
        context = withAgentChatApprovalGrant(context, authorized.grant)
        triggerInput = { ...triggerInput, messages: authorized.messages }
      }
      await recordChannelDeliveryEvidence(delivery, {
        type: "accepted",
        runId: triggerInput.run?.runId,
      })
      await recordChannelDeliveryEvidence(delivery, {
        type: "invocation.started",
        runId: triggerInput.run?.runId,
      })
      if (processResumable) resumableClaim?.signal?.throwIfAborted()
      let result = await runWithRuntimeCloudflareEnv(
        context,
        async () =>
          // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
          await streamAgentTrigger(agent as never, context as never, "chat.message", triggerInput, {
            output: "ui-message-stream",
          }),
      )
      if (approvalCustody) result = approvalCustody.observe(result)
      let response = await toAgentChatFetchResponse(result, delivery, triggerInput.run?.runId)
      if (triggerInput.run?.runId) {
        response = withAgentChatInvocationId(response, await agentInvocationId(triggerInput.run.runId, agentName))
      }
      if (!resumableClaim) return runCancellation ? runCancellation.track(response) : response
      return await resumableClaim.complete(response, {
        messageId: resumableMessageId,
        submissionId,
        runId: triggerInput.run?.runId,
        waitUntil: promise => context.waitUntil(promise),
      })
    } catch (error) {
      await resumableClaim?.fail(error)
      if (delivery) {
        await settleChannelDeliveryInvocation(delivery, "failed", "failed", {
          error: channelDeliveryError(error),
        })
      }
      if (processResumable && resumableClaim?.signal?.aborted) return new Response(null, { status: 204 })
      return agentChatFetchErrorResponse(error)
    }
  }
  // A plain Fetch host sends only the Response of the route, so the route adds the headers that code prepared through
  // the Standard Context of the request, such as the cookie deletions of `authenticated()`.
  const handler: AgentChannelChatRouteHandler = async (request, handlerOptions = {}) => sendPreparedResponse(request, await respond(request, handlerOptions))
  handler.deliveries = async (request, handlerOptions = {}) => {
    const context = createRuntimeContext(
      request,
      undefined,
      await resolveRuntimeWaitUntil(handlerOptions.waitUntil),
      handlerOptions.cloudflare,
      handlerOptions.runtime,
      handlerOptions.capabilities,
      routeAgentIdentity(handlerOptions),
    )
    const agentName = context.agentIdentity?.name || "agent"
    const registration = {
      channelId: routeOptions.channelId || "http",
      id: routeOptions.channelId || "http",
      provider: routeOptions.origin || "http",
    }
    const chatOptions = getChannelChatOptions(agent, routeOptions.channelId, getAgentChatOptions(agent)) || {}
    const { state } = await resolveChatState(chatOptions, context, registration, handlerOptions)
    await state.connect()
    return await withDeliveryInvocationIds(
      await readAgentChannelDeliveries(state, handlerOptions.limit, `chat:${agentName}:${registration.provider}:`),
      routeAgentInvocationName(agent, context.agentIdentity),
    )
  }
  return handler
}

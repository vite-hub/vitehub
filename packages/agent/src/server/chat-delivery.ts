/*
 * Chat delivery: posts the output of an Agent Invocation to a chat thread.
 *
 * This module owns:
 * - the text stream of Agent output, the native or fallback stream post, and the typing refresh.
 * - the Discord split of long content, and the manual delivery placeholder with its progress updates.
 * - the post of one message as a native reply, with its attachments and delivery artifacts.
 * - the error fallback message and the arguments of the `chat.onError` hook.
 * - the chat finish extension: the messages that an Agent queues during a run, and their delivery after the
 *   primary reply.
 * - the timeout of a chat Invocation and the Cloudflare background deadline.
 *
 * Callers rely on these invariants:
 * - Citations are formatted before a message is posted. A stream also loses echoed message metadata.
 * - A fallback placeholder is deleted when the native stream sends its first chunk or when the delivery is aborted.
 * - A stream delivery that is aborted after its post deletes the posted message.
 * - On Cloudflare, an Invocation gets 28 seconds of the 30 second background limit. The error fallback text must
 *   resolve within the next second, so that 1 second stays to post it.
 * - A chat Invocation timeout aborts the controller with `AGENT_R0820`. A host restart ends the wait at once.
 *
 * This module does not start Invocations, admit messages, read the webhook queue, or resolve Chat State.
 */
import { formatChannelCitationMessage, formatChannelCitationStream, formatChannelCitationText, transformChannelTextStream } from "../internal/channel-citations.ts"
import { getViteHubErrorShape } from "@vite-hub/runtime"
import { StreamingPlan, convertEmojiPlaceholders } from "chat"
import { appendLatestFinalText, hasTraceableStreamResult, isAsyncIterable, streamAgentOutputToEvents } from "../agent-output.ts"
import { toAgentPublicError } from "../agent-error.ts"
import { CHAT_FINISH_EXTENSION_CONTEXT_KEY, resolveChatErrorFallbackText } from "../chat-trigger.ts"
import { uiMessagesToAgentMessages } from "../chat-message-input.ts"
import { deliveryArtifactAttachments } from "../delivery-artifacts.ts"
import { isRuntimeRecord } from "../internal/runtime-type.ts"
import { agentInvokerLabel } from "../invoker.ts"
import { createChatMetadataEchoFilter, stripEchoedChatMessageMetadata } from "../internal/chat-message-header.ts"
import { chatFinishDeliveryRegistrarKey, chatFinishDirectReplyTrace, chatFinishPrimaryReplyTrace } from "../internal/chat-finish-delivery.ts"
import type { ChatFinishDeliveryCallback, ChatFinishDeliveryCapture, ChatFinishDeliveryRegistrar } from "../internal/chat-finish-delivery.ts"
import { isChatReplyTargetId } from "../internal/chat-reply.ts"
import type { ViteAgentRouteRuntimeConfig, ViteAgentRouteRuntimeContext } from "./route-runtime.ts"
import { isTextChatMessage } from "./chat-messages.ts"
import type { AgentChatMessageTriggerInput } from "../chat-trigger.ts"
import type { AgentChatErrorHookArgs, AgentChatFinishExtension, AgentChatMessage, AgentChatOptions, PublishedAgentDeliveryArtifact, AgentInvocationReference, AgentInvoker, AgentRunInput, AgentRunMetadata, AgentToolStepItem, AgentWaitUntil, AgentWebhookRegistrationDefinition } from "../types.ts"
import type { Adapter, AdapterPostableMessage, Attachment, Message as ChatSdkMessage, Thread } from "chat"
import { agentDiagnostics } from "../agent-diagnostics.ts"
import { serializeErrorForLog } from "./route-support.ts"
import { channelDeliveryError } from "./channel-delivery-evidence.ts"
import { chatRegistrationOrigin } from "./chat-state.ts"
import { transcriptThreads } from "./chat-transcripts.ts"

const chatFinishMessagesKey = Symbol("vitehub.chat.finish.messages")

const chatNativeStreamUpdateIntervalMs = 1

const chatTypingRefreshIntervalMs = 4000

const chatTypingRefreshTimeoutMs = 2000

interface QueuedChatFinishMessage {
  callbacks: ChatFinishDeliveryCallback[]
  directCallback?: ChatFinishDeliveryCallback
  message: AgentChatMessage
  shouldSkip?: () => boolean
  continueOnError?: boolean
  onError?: () => void
}

export type AgentChatQueuedFinishExtension = AgentChatFinishExtension & ChatFinishDeliveryRegistrar & {
  [chatFinishMessagesKey]: QueuedChatFinishMessage[]
}

export interface ChatTypingRefresh {
  stop(): void
}

export async function collectAgentOutput(
  result: unknown,
  onProgress?: (event: unknown) => void,
  onToolResult?: (result: AgentToolStepItem) => void,
): Promise<string> {
  if (result instanceof Response) {
    if (result.headers.get("content-type")?.includes("application/json")) {
      const body = await result
        .clone()
        .json()
        .catch(() => undefined)
      if (isRuntimeRecord(body) && typeof body.text === "string") {
        return body.text
      }
    }
    return await result.text()
  }

  if (result && typeof result === "object" && !isAsyncIterable(result) && !hasTraceableStreamResult(result)) {
    const descriptor = Object.getOwnPropertyDescriptor(result, "text")
    const text = descriptor && "value" in descriptor ? descriptor.value : undefined
    if (typeof text === "string") return text.trim()
  }

  let explicitPhaseSeen = false
  let finalText = ""
  let finalTextId: string | undefined
  let unphasedText = ""
  for await (const event of streamAgentOutputToEvents(result)) {
    onProgress?.(event)
    if (event.type === "text-delta") {
      if (event.phase === undefined) {
        if (!explicitPhaseSeen) unphasedText += event.text
      } else {
        explicitPhaseSeen = true
        unphasedText = ""
        if (event.phase === "final") {
          const next = appendLatestFinalText(finalText, finalTextId, event)
          finalText = next.text
          finalTextId = next.identity
        }
      }
    }
    if (event.type === "tool-result" && !event.error) {
      onToolResult?.({
        output: event.output,
        toolCallId: event.id,
        toolName: event.name,
      })
    }
    if (event.type === "error") {
      throw agentDiagnostics.AGENT_R0784({ message: event.error })
    }
  }
  return (explicitPhaseSeen ? finalText : unphasedText).trim()
}

const manualDeliveryProgressDrainTimeoutMs = 100

function progressSummaryFromEvent(event: unknown): string | undefined {
  if (!isRuntimeRecord(event) || event.type !== "data-progress-summary") return
  const summary = isRuntimeRecord(event.data) && typeof event.data.summary === "string" ? event.data.summary.trim() : ""
  return summary || undefined
}

export function createManualDeliveryProgressUpdater(
  manualDelivery: { placeholder?: unknown },
  waitUntil: AgentWaitUntil,
  abortSignal?: AbortSignal,
  options?: { footer?: string, intervalMs?: number, updates?: "commentary" },
): {
  finish: () => Promise<void>
  update: (event: unknown) => void
} {
  let latest: string | undefined
  let commentary = ""
  let commentaryId: unknown
  let active = true
  let draining: Promise<void> | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let lastUpdateAt = 0

  const textFromEvent = (event: unknown): string | undefined => {
    if (options?.updates === "commentary") {
      // Codex sends most of its live progress as reasoning summaries, such as "**Inspecting the config**".
      // Only a provider Driver emits `reasoning-delta`; reasoning text that a custom Driver marks with a phase stays hidden.
      const progress = isRuntimeRecord(event) && typeof event.text === "string"
        && ((event.type === "text-delta" && event.phase === "commentary") || event.type === "reasoning-delta")
      if (!progress) return
      // Show the current step, not the whole run: a new commentary segment replaces the previous one.
      if (event.id !== undefined) {
        if (commentaryId !== undefined && event.id !== commentaryId) commentary = ""
        commentaryId = event.id
      }
      commentary += event.text
      return commentary.trim() || undefined
    }
    return progressSummaryFromEvent(event)
  }

  const drain = async () => {
    if (!active || !latest || !manualDelivery.placeholder) return
    const summary = latest
    latest = undefined
    await replaceManualDeliveryPlaceholder(manualDelivery.placeholder, {
      markdown: `${summary}${options?.footer ?? ""}`,
    }).catch(() => false)
    lastUpdateAt = Date.now()
  }
  const startDrain = () => {
    if (draining) return
    const intervalMs = options?.intervalMs ?? 0
    const delay = Math.max(0, intervalMs - (Date.now() - lastUpdateAt))
    if (delay > 0) {
      if (!timer) timer = setTimeout(() => {
        timer = undefined
        startDrain()
      }, delay)
      return
    }
    draining = drain().finally(() => {
      draining = undefined
      if (active && latest && manualDelivery.placeholder) startDrain()
    })
  }

  return {
    async finish() {
      active = false
      if (timer) clearTimeout(timer)
      if (!draining) return

      let timeout: ReturnType<typeof setTimeout> | undefined
      const drained = await Promise.race([
        draining.then(() => true),
        new Promise<false>((resolve) => {
          timeout = setTimeout(() => resolve(false), manualDeliveryProgressDrainTimeoutMs)
        }),
      ])
      if (timeout) clearTimeout(timeout)
      if (drained || !manualDelivery.placeholder) return

      const stalePlaceholder = manualDelivery.placeholder
      manualDelivery.placeholder = undefined
      if (abortSignal?.aborted) {
        waitUntil(deleteManualDeliveryPlaceholder(stalePlaceholder).catch(() => undefined))
        return
      }
      const cleanup = draining.then(async () => {
        await deleteManualDeliveryPlaceholder(stalePlaceholder).catch(() => undefined)
      })
      waitUntil(cleanup)
    },
    update(event) {
      if (!manualDelivery.placeholder) return
      const summary = textFromEvent(event)
      if (!summary) return
      latest = summary
      startDrain()
    },
  }
}

type ChatTextStream = AsyncIterable<string> & {
  getText: () => string
}

interface ChatTextStreamController {
  close: () => void
  discard: () => void
  fail: (error: unknown) => void
  stream: ChatTextStream
  write: (text: string) => void
}

const discordMaxContentLength = 2000

const discordLongContentModeSymbol = Symbol.for("vitehub.discord.longContent.mode")

export function startChatTypingRefresh(thread: Thread, context: ViteAgentRouteRuntimeContext): ChatTypingRefresh {
  let stopped = false
  let timeout: ReturnType<typeof setTimeout> | undefined
  let wake: (() => void) | undefined
  let cancelTypingWait: (() => void) | undefined

  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      wake = resolve
      timeout = setTimeout(() => {
        timeout = undefined
        wake = undefined
        resolve()
      }, ms)
    })

  const boundedStartTyping = async () => {
    let limit: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([
        thread.startTyping().catch(() => undefined),
        new Promise<void>((resolve) => {
          cancelTypingWait = resolve
          limit = setTimeout(resolve, chatTypingRefreshTimeoutMs)
        }),
      ])
    } finally {
      cancelTypingWait = undefined
      if (limit) {
        clearTimeout(limit)
      }
    }
  }

  const task = (async () => {
    while (!stopped) {
      await boundedStartTyping()
      if (!stopped) {
        await sleep(chatTypingRefreshIntervalMs)
      }
    }
  })()

  context.waitUntil(task)

  return {
    stop() {
      if (stopped) return
      stopped = true
      if (timeout) {
        clearTimeout(timeout)
        timeout = undefined
      }
      cancelTypingWait?.()
      wake?.()
      wake = undefined
    },
  }
}

function createChatTextStream(): ChatTextStreamController {
  const chunks: string[] = []
  let collected = ""
  let discarded = false
  let failure: unknown
  let finished = false
  let wake: (() => void) | undefined
  const notify = () => {
    wake?.()
    wake = undefined
  }
  const stream: ChatTextStream = {
    async *[Symbol.asyncIterator]() {
      try {
        for (;;) {
          if (chunks.length) {
            yield chunks.shift()!
            continue
          }
          if (failure !== undefined) throw failure
          if (finished) return
          await new Promise<void>((resolve) => {
            wake = resolve
          })
        }
      } finally {
        if (!finished) {
          discarded = true
          chunks.length = 0
        }
      }
    },
    getText: () => collected,
  }
  return {
    close() {
      if (finished) return
      finished = true
      notify()
    },
    discard() {
      discarded = true
      chunks.length = 0
      finished = true
      notify()
    },
    fail(error) {
      if (finished) return
      failure = error
      notify()
    },
    stream,
    write(text) {
      if (!text || discarded || finished) return
      collected += text
      chunks.push(text)
      notify()
    },
  }
}

export function streamAgentOutputToChatText(result: Promise<unknown>, onToolResult?: (result: AgentToolStepItem) => void): ChatTextStream {
  let collected = ""
  return {
    async *[Symbol.asyncIterator]() {
      const output = await result
      if (output instanceof Response) {
        if (output.headers.get("content-type")?.includes("application/json")) {
          const body = await output
            .clone()
            .json()
            .catch(() => undefined)
          if (isRuntimeRecord(body)) {
            if (typeof body.text === "string") {
              collected += body.text
              yield body.text
            }
            return
          }
        }
        const bodyText = await output.text()
        collected += bodyText
        yield bodyText
        return
      }

      for await (const event of streamAgentOutputToEvents(output)) {
        if (event.type === "tool-result" && !event.error) {
          onToolResult?.({
            output: event.output,
            toolCallId: event.id,
            toolName: event.name,
          })
        }
        if (event.type === "text-delta") {
          collected += event.text
          yield event.text
        }
        if (event.type === "error") {
          throw agentDiagnostics.AGENT_R0785({ message: event.error })
        }
      }
    },
    getText: () => collected,
  }
}

export function streamAgentOutputToChatReplies(
  result: Promise<unknown>,
  options: {
    commentary: "hidden" | "message"
    onCommentary: (stream: ChatTextStream, discard: () => void) => void
    onFinal: (stream: ChatTextStream) => void
    onToolResult?: (result: AgentToolStepItem) => void
  },
): { completion: Promise<void> } {
  const commentary = createChatTextStream()
  const final = createChatTextStream()
  let commentaryStarted = false
  let finalStarted = false
  let explicitPhaseSeen = false
  const unphasedText: string[] = []
  const startFinal = () => {
    if (finalStarted) return
    finalStarted = true
    commentary.close()
    options.onFinal(final.stream)
  }
  const completion = (async () => {
    try {
      const output = await result
      const events =
        output instanceof Response
          ? (async function* () {
              for await (const text of streamAgentOutputToChatText(Promise.resolve(output))) {
                // SAFETY: The owning Agent runtime boundary establishes the asserted representation before this value is used.
                yield { phase: undefined, text, type: "text-delta" as const }
              }
            })()
          : streamAgentOutputToEvents(output)
      for await (const event of events) {
        if (event.type === "tool-result" && !event.error) {
          options.onToolResult?.({
            output: event.output,
            toolCallId: event.id,
            toolName: event.name,
          })
        }
        if (event.type === "error") throw agentDiagnostics.AGENT_R0786({ message: event.error })
        if (event.type !== "text-delta" || !event.text) continue
        if (event.phase === undefined) {
          if (!explicitPhaseSeen) unphasedText.push(event.text)
          continue
        }
        explicitPhaseSeen = true
        unphasedText.length = 0
        if (event.phase === "commentary" && !finalStarted) {
          if (options.commentary === "message" && !commentaryStarted) {
            commentaryStarted = true
            options.onCommentary(commentary.stream, commentary.discard)
          }
          if (commentaryStarted) commentary.write(event.text)
          continue
        }
        if (event.phase !== "final") continue
        startFinal()
        final.write(event.text)
      }
      if (!explicitPhaseSeen && unphasedText.length) {
        startFinal()
        for (const text of unphasedText) final.write(text)
      }
    } catch (error) {
      commentary.fail(error)
      final.fail(error)
      throw error
    } finally {
      commentary.close()
      final.close()
    }
  })()
  return { completion }
}

function chatStreamPostable(thread: Thread, response: ChatTextStream): ChatTextStream | StreamingPlan {
  return thread.adapter.stream ? new StreamingPlan(response, { updateIntervalMs: chatNativeStreamUpdateIntervalMs }) : response
}

function discordLongContentMode(adapter: Adapter): "split" | undefined {
  // SAFETY: The surrounding route guards establish this record shape before the value crosses the internal boundary.
  return (adapter as Adapter & { [discordLongContentModeSymbol]?: "split" })[discordLongContentModeSymbol]
}

function splitContentAtLimit(content: string, limit: number): string[] {
  const parts: string[] = []
  let rest = content.trimEnd()
  while (rest.length > limit) {
    let index = -1
    for (const marker of ["\n\n", "\n"]) {
      index = rest.lastIndexOf(marker, limit)
      if (index > 0) {
        index += marker.length
        break
      }
    }
    if (index <= 0) {
      for (let i = limit; i > 0; i--) {
        if (/\s/.test(rest[i] || "")) {
          index = i + 1
          break
        }
      }
    }
    if (index <= 0) index = limit
    parts.push(rest.slice(0, index).trimEnd())
    rest = rest.slice(index).trimStart()
  }
  if (rest) parts.push(rest)
  return parts
}

function discordContentParts(content: string): string[] {
  if (content.length <= discordMaxContentLength) return [content]
  let total = Math.ceil(content.length / (discordMaxContentLength - " (1/1)".length))
  while (true) {
    const markerLength = ` (${total}/${total})`.length
    const parts = splitContentAtLimit(content, discordMaxContentLength - markerLength)
    if (parts.length === total) {
      return parts.map((part, index) => `${part} (${index + 1}/${total})`)
    }
    total = parts.length
  }
}

function hasChatFiles(postable: AdapterPostableMessage): boolean {
  if (typeof postable !== "object" || postable === null || postable === null) return false
  // SAFETY: The surrounding route guards establish this record shape before the value crosses the internal boundary.
  const value = postable as { attachments?: unknown[]; files?: unknown[] }
  return (Array.isArray(value.attachments) && value.attachments.length > 0) || (Array.isArray(value.files) && value.files.length > 0)
}

function renderDiscordPostable(adapter: Adapter, postable: AdapterPostableMessage): string | undefined {
  if (hasChatFiles(postable)) return undefined
  if (typeof postable === "object" && postable !== null && ("card" in postable || "type" in postable)) return undefined
  const adapterBoundary: unknown = adapter
  // SAFETY: Chat SDK adapters may expose this optional converter extension; optional access preserves adapters without it.
  const converter = (adapterBoundary as Adapter & { formatConverter?: { renderPostable?: (message: AdapterPostableMessage) => string } }).formatConverter
  if (converter?.renderPostable) {
    return convertEmojiPlaceholders(converter.renderPostable(postable), "discord")
  }
  if (typeof postable === "string") return postable
  if (typeof postable === "object" && postable !== null && "raw" in postable && typeof postable.raw === "string") return postable.raw
  if (typeof postable === "object" && postable !== null && "markdown" in postable && typeof postable.markdown === "string") return postable.markdown
}

export async function postDiscordSplitContent(thread: Thread, postable: AdapterPostableMessage, abortSignal?: AbortSignal): Promise<boolean> {
  if (discordLongContentMode(thread.adapter) !== "split") return false
  const rendered = renderDiscordPostable(thread.adapter, postable)
  if (!rendered || rendered.length <= discordMaxContentLength) return false
  const sentMessages: unknown[] = []
  for (const part of discordContentParts(rendered)) {
    const sent = await thread.post({ raw: part })
    sentMessages.push(sent)
    if (abortSignal?.aborted) {
      await Promise.allSettled(sentMessages.map(deleteManualDeliveryPlaceholder))
      abortSignal.throwIfAborted()
    }
  }
  return true
}

async function finishDiscordSplitStream(thread: Thread, sent: unknown, markdown: string, abortSignal?: AbortSignal): Promise<void> {
  if (!markdown || discordLongContentMode(thread.adapter) !== "split") return
  const rendered = renderDiscordPostable(thread.adapter, { markdown })
  if (!rendered || rendered.length <= discordMaxContentLength) return
  const [first, ...rest] = discordContentParts(rendered)
  const sentMessages = sent ? [sent] : []
  if (first && sent && typeof sent === "object" && "edit" in sent && typeof sent.edit === "function") {
    await sent.edit({ attachments: [], raw: first })
  } else if (first) {
    sentMessages.push(await thread.post({ raw: first }))
  }
  if (abortSignal?.aborted) {
    await Promise.allSettled(sentMessages.map(deleteManualDeliveryPlaceholder))
    abortSignal.throwIfAborted()
  }
  for (const part of rest) {
    abortSignal?.throwIfAborted()
    sentMessages.push(await thread.post({ raw: part }))
    if (abortSignal?.aborted) {
      await Promise.allSettled(sentMessages.map(deleteManualDeliveryPlaceholder))
      abortSignal.throwIfAborted()
    }
  }
}

function sentMessageText(sent: unknown): string {
  return sent && typeof sent === "object" && "text" in sent && typeof sent.text === "string" ? sent.text : ""
}

async function removeAbortedChatDelivery(sent: unknown, abortSignal?: AbortSignal): Promise<void> {
  if (!abortSignal?.aborted) return
  await deleteManualDeliveryPlaceholder(sent)
  abortSignal.throwIfAborted()
}

async function settleChatCleanup(task: Promise<unknown>, maximumDeadline?: number, abortSignal?: AbortSignal): Promise<void> {
  const abortableTask = abortSignal
    ? new Promise<unknown>((resolve, reject) => {
        const onAbort = () => {
          abortSignal.removeEventListener("abort", onAbort)
          reject(abortSignal.reason)
        }
        abortSignal.addEventListener("abort", onAbort, { once: true })
        task.then(
          (value) => {
            abortSignal.removeEventListener("abort", onAbort)
            resolve(value)
          },
          (error) => {
            abortSignal.removeEventListener("abort", onAbort)
            reject(error)
          },
        )
        if (abortSignal.aborted) onAbort()
      })
    : task
  await enforceChatInvocationTimeout(abortableTask, maximumDeadline === undefined ? undefined : Math.max(0, maximumDeadline - Date.now())).catch(
    () => undefined,
  )
}

export async function postChatStream(
  thread: Thread,
  response: ChatTextStream,
  fallback: string | null | undefined,
  waitUntil: AgentWaitUntil,
  abortSignal?: AbortSignal,
  maximumDeadline?: number,
): Promise<void> {
  if (fallback) fallback = formatChannelCitationText(fallback)
  const originalResponse = response
  response = {
    getText: () => formatChannelCitationText(stripEchoedChatMessageMetadata(originalResponse.getText())),
    [Symbol.asyncIterator]: () => formatChannelCitationStream(transformChannelTextStream(originalResponse, createChatMetadataEchoFilter))[Symbol.asyncIterator](),
  }
  abortSignal?.throwIfAborted()
  let sent: unknown
  if (fallback === undefined) {
    // SAFETY: The route normalized this value for an internal boundary whose generic signature cannot express the narrowed variant.
    sent = await thread.post(chatStreamPostable(thread, response) as never)
    await removeAbortedChatDelivery(sent, abortSignal)
    await finishDiscordSplitStream(thread, sent, response.getText() || sentMessageText(sent), abortSignal)
    await removeAbortedChatDelivery(sent, abortSignal)
    return
  }

  if (thread.adapter.stream) {
    const adapter = thread.adapter
    const nativeStream = adapter.stream!.bind(adapter)
    const placeholder = fallback === null ? Promise.resolve(undefined) : adapter.postMessage(thread.id, fallback)
    let cleared = false
    let clearing: Promise<void> | undefined
    let clearRequested = false
    const clearPlaceholder = async () => {
      if (cleared) return
      if (clearing) return clearing
      clearing = settleChatCleanup(
        placeholder.then(async (message) => {
          if (!message?.id) return
          await adapter.deleteMessage(message.threadId || thread.id, message.id)
          cleared = true
        }),
        maximumDeadline,
        abortSignal,
      ).finally(() => {
        clearing = undefined
      })
      return clearing
    }
    const finishPlaceholder = () => {
      waitUntil(clearPlaceholder().then(() => (cleared || abortSignal?.aborted ? undefined : clearPlaceholder())))
    }
    abortSignal?.addEventListener("abort", finishPlaceholder, { once: true })
    const nativeResponse: ChatTextStream = {
      getText: response.getText,
      async *[Symbol.asyncIterator]() {
        for await (const chunk of response) {
          // Consuming a native stream chunk means the adapter has visible output to replace the fallback.
          if (!clearRequested) {
            clearRequested = true
            void clearPlaceholder()
          }
          yield chunk
        }
      },
    }
    // SAFETY: The surrounding route guards establish this record shape before the value crosses the internal boundary.
    const chatThread = thread as Thread & {
      _adapter?: Adapter
      _fallbackStreamingPlaceholderText?: string | null
    }
    const previousAdapter = chatThread._adapter
    const previousFallback = chatThread._fallbackStreamingPlaceholderText
    // Chat SDK does not expose whether native streaming was accepted (https://github.com/vercel/chat/issues/1178).
    chatThread._adapter = new Proxy(adapter, {
      get(target, property) {
        if (property === "stream") {
          return async (...args: Parameters<typeof nativeStream>) => {
            const raw = await nativeStream(...args)
            return raw
          }
        }
        if (property === "postMessage" && fallback !== null) {
          return async (...args: Parameters<Adapter["postMessage"]>) => {
            if (args[0] === thread.id && args[1] === fallback) {
              const message = await placeholder
              if (message) {
                cleared = true
                return message
              }
            }
            return adapter.postMessage(...args)
          }
        }
        const value = Reflect.get(target, property, target)
        return typeof value === "function" ? value.bind(target) : value
      },
    })
    chatThread._fallbackStreamingPlaceholderText = fallback
    try {
      // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
      sent = await thread.post(chatStreamPostable(thread, nativeResponse) as never)
      // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
      await removeAbortedChatDelivery(sent, abortSignal)
      await finishDiscordSplitStream(thread, sent, response.getText() || sentMessageText(sent), abortSignal)
      await removeAbortedChatDelivery(sent, abortSignal)
    } finally {
      abortSignal?.removeEventListener("abort", finishPlaceholder)
      chatThread._adapter = previousAdapter
      chatThread._fallbackStreamingPlaceholderText = previousFallback
      finishPlaceholder()
    }
    return
  }

  // Chat SDK has no per-stream fallback option; replace this when it exposes one
  // (https://github.com/vercel/chat/issues/1178).
  const adapter = thread.adapter
  const placeholder = fallback === null ? Promise.resolve(undefined) : adapter.postMessage(thread.id, fallback)
  const clearPlaceholder = () => {
    waitUntil(
      settleChatCleanup(
        placeholder.then(async (message) => {
          if (message?.id) await adapter.deleteMessage(message.threadId || thread.id, message.id)
        }),
        maximumDeadline,
        abortSignal,
      ),
    )
  }
  abortSignal?.addEventListener("abort", clearPlaceholder, { once: true })
  // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
  const chatThread = thread as Thread & {
    // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
    _adapter?: Adapter
    _fallbackStreamingPlaceholderText?: string | null
  }
  const previousAdapter = chatThread._adapter
  const previous = chatThread._fallbackStreamingPlaceholderText
  chatThread._adapter = new Proxy(adapter, {
    get(target, property) {
      if (property === "postMessage" && fallback !== null) {
        return async (...args: Parameters<Adapter["postMessage"]>) => {
          if (args[0] === thread.id && args[1] === fallback) {
            return await placeholder
          }
          return adapter.postMessage(...args)
        }
      }
      const value = Reflect.get(target, property, target)
      return typeof value === "function" ? value.bind(target) : value
    },
  })
  chatThread._fallbackStreamingPlaceholderText = fallback
  try {
    // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
    sent = await thread.post(chatStreamPostable(thread, response) as never)
    await removeAbortedChatDelivery(sent, abortSignal)
    await finishDiscordSplitStream(thread, sent, response.getText() || sentMessageText(sent), abortSignal)
    await removeAbortedChatDelivery(sent, abortSignal)
  } finally {
    abortSignal?.removeEventListener("abort", clearPlaceholder)
    chatThread._adapter = previousAdapter
    chatThread._fallbackStreamingPlaceholderText = previous
  }
}

export function chatErrorHookArgs(
  thread: Thread,
  message: ChatSdkMessage,
  input: AgentChatMessageTriggerInput | undefined,
  run: AgentRunMetadata | undefined,
  error: unknown,
  toolResults: AgentToolStepItem[],
  abortSignal?: AbortSignal,
  onPost?: () => void,
  invocation?: AgentInvocationReference,
  consoleLink = false,
): AgentChatErrorHookArgs<ViteAgentRouteRuntimeConfig> {
  const inputMessage = input?.messages.at(-1)
  // SAFETY: The surrounding route guards establish this record shape before the value crosses the internal boundary.
  const metadata = inputMessage?.metadata && typeof inputMessage.metadata === "object" && inputMessage.metadata !== null ? (inputMessage.metadata as Record<string, unknown>) : undefined
  return {
    error,
    publicError: toAgentPublicError(error, "http"),
    history: input ? uiMessagesToAgentMessages(input.messages) : [],
    message: {
      id: inputMessage?.id || message.id,
      ...(metadata ? { metadata } : {}),
      text: message.text,
    },
    run,
    ...(invocation ? { invocation } : {}),
    toolResults: [...toolResults],
    thread: {
      post: async (postedMessage) => {
        const consoleUrl = consoleLink ? invocation?.consoleUrl : undefined
        // SAFETY: The error hook accepts the same chat message payloads as postChatMessage.
        const posted = postedMessage as AgentChatMessage
        const message = consoleUrl && typeof postedMessage === "string" && !postedMessage.includes(consoleUrl)
          ? `${postedMessage}\n\nDetails: ${consoleUrl}`
          : consoleUrl && isTextChatMessage(posted) && !posted.text.includes(consoleUrl)
            ? { ...posted, text: `${posted.text}\n\nDetails: ${consoleUrl}` }
            : postedMessage
        // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
        await postChatMessage(thread, message as AgentChatMessage, abortSignal)
        // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
        onPost?.()
      },
    },
  }
}

function chatMessageDeliveryArtifacts(message: AgentChatMessage): readonly PublishedAgentDeliveryArtifact[] {
  // SAFETY: The surrounding route guards establish this record shape before the value crosses the internal boundary.
  const artifacts = (message as { artifacts?: unknown }).artifacts
  // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
  return Array.isArray(artifacts) ? (artifacts as readonly PublishedAgentDeliveryArtifact[]) : []
  // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
}

// Chat SDK keeps the triggering message only on the handler's ThreadImpl. Read it by shape, because an adapter can load another copy of `chat`.
function chatReplyTargetId(thread: Thread): string | undefined {
  if (!thread.adapter.reply) return undefined
  const target: unknown = Reflect.get(thread, "_currentMessage")
  if (!isRuntimeRecord(target) || target.threadId !== thread.id || (isRuntimeRecord(target.author) && (target.author.isMe === true || target.author.isBot === true))) return undefined
  return isChatReplyTargetId(target.id) ? target.id : undefined
}

/** Answers the triggering message as a native reply when the adapter supports it. */
export async function postChatReply(thread: Thread, message: AdapterPostableMessage): Promise<unknown> {
  const targetId = chatReplyTargetId(thread)
  return targetId ? await thread.reply(targetId, message) : await thread.post(message)
}

export async function postChatMessage(thread: Thread, message: AgentChatMessage, abortSignal?: AbortSignal): Promise<void> {
  message = formatChannelCitationMessage(message)
  if (isAsyncIterable(message)) {
    let markdown = ""
    const stream = (async function* () {
      for await (const chunk of message) {
        markdown += chunk
        yield chunk
      }
    })()
    const sent = await thread.post(thread.adapter.stream ? new StreamingPlan(stream) : stream)
    await removeAbortedChatDelivery(sent, abortSignal)
    await finishDiscordSplitStream(thread, sent, markdown || sentMessageText(sent), abortSignal)
    await removeAbortedChatDelivery(sent, abortSignal)
    return
  }
  if (typeof message !== "object" || message === null) {
    if (await postDiscordSplitContent(thread, message, abortSignal)) return
    await removeAbortedChatDelivery(await postChatReply(thread, message), abortSignal)
    return
  }

  const attachments = deliveryArtifactAttachments(chatMessageDeliveryArtifacts(message))
  if (!attachments.length) {
    // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
    const postable = isTextChatMessage(message) ? message.text : (message as AdapterPostableMessage)
    if (await postDiscordSplitContent(thread, postable, abortSignal)) return
    await removeAbortedChatDelivery(await postChatReply(thread, postable), abortSignal)
    return
  }

  if (isTextChatMessage(message)) {
    await removeAbortedChatDelivery(await postChatReply(thread, { attachments, raw: message.text }), abortSignal)
    return
  }

  // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
  const { artifacts: _artifacts, ...postable } = message as Exclude<AgentChatMessage, string | { text: string }> & {
    // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
    artifacts?: readonly PublishedAgentDeliveryArtifact[]
    attachments?: unknown
  }
  await removeAbortedChatDelivery(
    // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
    await postChatReply(thread, {
      ...postable,
      // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
      attachments: [...(Array.isArray(postable.attachments) ? (postable.attachments as Attachment[]) : []), ...attachments],
      // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
    } as AdapterPostableMessage),
    abortSignal,
  )
}

async function replaceManualDeliveryPlaceholder(placeholder: unknown, message: AgentChatMessage): Promise<boolean> {
  message = formatChannelCitationMessage(message)
  if (!placeholder || typeof placeholder !== "object" || !("edit" in placeholder) || typeof placeholder.edit !== "function") return false
  // SAFETY: The surrounding route guards establish this record shape before the value crosses the internal boundary.
  const target = placeholder as { edit: (message: unknown) => Promise<unknown> }
  if (isAsyncIterable(message)) {
    let markdown = ""
    for await (const chunk of message) markdown += chunk
    await target.edit({ markdown })
    return true
  }
  if (typeof message !== "object" || message === null) {
    await target.edit(message)
    return true
  }
  if (deliveryArtifactAttachments(chatMessageDeliveryArtifacts(message)).length) return false
  await target.edit(isTextChatMessage(message) ? message.text : message)
  return true
}

export async function deleteManualDeliveryPlaceholder(placeholder: unknown): Promise<void> {
  const message = "Manual chat delivery could not remove its placeholder."
  if (!placeholder || typeof placeholder !== "object" || !("delete" in placeholder) || typeof placeholder.delete !== "function") {
    throw agentDiagnostics.AGENT_R0818({ message: message })
  }
  try {
    // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
    await (placeholder as { delete: () => Promise<unknown> }).delete()
    // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
  } catch (cause) {
    throw agentDiagnostics.AGENT_R0819({ message: message, cause })
  }
}

async function deliverToManualDeliveryPlaceholder(placeholder: unknown, message: AgentChatMessage, beforeDelete?: () => void): Promise<boolean> {
  if (!placeholder) return false
  if (await replaceManualDeliveryPlaceholder(placeholder, message).catch(() => false)) return true
  beforeDelete?.()
  await deleteManualDeliveryPlaceholder(placeholder)
  return false
}

export interface ManualChatDeliveryState {
  errorFallback?: string
  placeholder?: unknown
  placeholderCleanup?: Promise<void>
}

const cloudflareChatBackgroundTimeoutMs = 30_000

const cloudflareChatFallbackTimeoutMs = 2_000

export const cloudflareChatInvocationTimeoutMs = cloudflareChatBackgroundTimeoutMs - cloudflareChatFallbackTimeoutMs

const chatFallbackDeliveryReserveMs = 1_000

export async function postChatErrorFallback(
  error: unknown,
  thread: Thread,
  message: ChatSdkMessage,
  options: AgentChatOptions | undefined,
  input: AgentChatMessageTriggerInput | undefined,
  run: AgentRunMetadata | undefined,
  toolResults: AgentToolStepItem[],
  manualDelivery?: ManualChatDeliveryState,
  maximumInvocationDeadline?: number,
  invocation?: AgentInvocationReference,
): Promise<boolean> {
  console.error({
    component: "@vite-hub/agent",
    error: serializeErrorForLog(error),
    event: "chat.message.error",
    message_id: message.id,
    thread_id: message.threadId,
  })
  const fallbackResolutionTimeout =
    maximumInvocationDeadline === undefined
      ? undefined
      : Math.max(0, maximumInvocationDeadline + cloudflareChatFallbackTimeoutMs - chatFallbackDeliveryReserveMs - Date.now())
  let callbackDelivered = false
  let resolveCallbackDelivery: (() => void) | undefined
  const callbackDelivery = new Promise<void>((resolve) => {
    resolveCallbackDelivery = resolve
  })
  const fallbackResolutionAbort = maximumInvocationDeadline === undefined ? undefined : new AbortController()
  const fallbackResolution = resolveChatErrorFallbackText(
    options,
    chatErrorHookArgs(thread, message, input, run, error, toolResults, fallbackResolutionAbort?.signal, () => {
      callbackDelivered = true
      resolveCallbackDelivery?.()
    }, invocation, options?.consoleLink),
    () => callbackDelivered,
    (resolution) => enforceChatInvocationTimeout(resolution, fallbackResolutionTimeout, fallbackResolutionAbort),
  )
  const fallback = typeof options?.errorFallbackText === "function"
    ? await Promise.race([fallbackResolution, callbackDelivery.then(() => undefined)])
    : await fallbackResolution
  if (callbackDelivered) fallbackResolutionAbort?.abort()
  if (fallback && manualDelivery) manualDelivery.errorFallback = fallback
  if (manualDelivery?.placeholderCleanup) {
    const cleanup = manualDelivery.placeholderCleanup.catch(() => undefined)
    if (maximumInvocationDeadline === undefined) await cleanup
    else {
      await enforceChatInvocationTimeout(
        cleanup,
        Math.max(0, maximumInvocationDeadline + cloudflareChatFallbackTimeoutMs - chatFallbackDeliveryReserveMs - Date.now()),
      ).catch(() => undefined)
    }
  }
  const fallbackPlaceholder = manualDelivery?.placeholderCleanup ? undefined : manualDelivery?.placeholder
  const fallbackDeliveryAbort = maximumInvocationDeadline === undefined ? undefined : new AbortController()
  const transcript = transcriptThreads.get(thread)
  let fallbackPost: unknown
  const fallbackDelivery = (async (): Promise<boolean> => {
    if (!fallback) {
      if (fallbackPlaceholder) await deleteManualDeliveryPlaceholder(fallbackPlaceholder)
      return true
    }
    if (await deliverToManualDeliveryPlaceholder(fallbackPlaceholder, fallback)) return true
    fallbackDeliveryAbort?.signal.throwIfAborted()
    // Record only after accepting the provider delivery; a late post is deleted below.
    const sent = await (transcript?.thread ?? thread).post(fallback).catch(() => undefined)
    if (!sent) return false
    if (fallbackDeliveryAbort?.signal.aborted) {
      await deleteManualDeliveryPlaceholder(sent)
      fallbackDeliveryAbort.signal.throwIfAborted()
    }
    fallbackPost = sent
    return true
  })()
  const delivered = maximumInvocationDeadline === undefined
    ? await fallbackDelivery
    : await enforceChatInvocationTimeout(
        fallbackDelivery,
        Math.max(0, maximumInvocationDeadline + cloudflareChatFallbackTimeoutMs - Date.now()),
        fallbackDeliveryAbort,
      ).catch(() => false)
  if (delivered && fallback && fallbackPost && transcript) {
    await transcript.recorder.outbound(
      transcript.thread.adapter,
      transcript.thread.id,
      isRuntimeRecord(fallbackPost) && typeof fallbackPost.id === "string" ? fallbackPost.id : undefined,
      fallback,
      transcript.userKey,
    )
  }
  return delivered
}

export function createChatFinishExtension(
  input: AgentChatMessageTriggerInput,
  registration: AgentWebhookRegistrationDefinition,
): AgentChatQueuedFinishExtension {
  const messages: QueuedChatFinishMessage[] = []
  const extension: AgentChatQueuedFinishExtension = {
    [chatFinishMessagesKey]: messages,
    [chatFinishDeliveryRegistrarKey]: (message, callback, options) => {
      const queued = messages.findLast(candidate => candidate.callbacks.length === 0 && Object.is(candidate.message, message))
      if (!queued) return false
      queued.directCallback = undefined
      queued.callbacks.push(callback)
      queued.shouldSkip = options?.shouldSkip
      queued.continueOnError = options?.continueOnError
      queued.onError = options?.onError
      return true
    },
    provider: chatRegistrationOrigin(registration),
    sendMessage: async (message) => {
      const queued = {
        callbacks: [],
        directCallback: chatFinishDirectReplyTrace(extension, message),
        message,
      } satisfies QueuedChatFinishMessage
      messages.push(queued)
    },
  }
  if (input.run) extension.run = input.run
  return extension
}

async function* abortableChatMessage(message: AsyncIterable<string>, abortSignal: AbortSignal): AsyncIterable<string> {
  const iterator = message[Symbol.asyncIterator]()
  let closed = false
  const close = async () => {
    if (closed) return
    closed = true
    await iterator.return?.().catch(() => undefined)
  }
  try {
    while (true) {
      abortSignal.throwIfAborted()
      const next = await new Promise<IteratorResult<string>>((resolve, reject) => {
        const onAbort = () => {
          void close()
          reject(abortSignal.reason)
        }
        abortSignal.addEventListener("abort", onAbort, { once: true })
        iterator
          .next()
          .then(resolve, reject)
          .finally(() => {
            abortSignal.removeEventListener("abort", onAbort)
          })
      })
      if (next.done) return
      yield next.value
    }
  } finally {
    await close()
  }
}

async function collectAbortableChatMessage(message: AsyncIterable<string>, abortSignal: AbortSignal): Promise<{ markdown: string }> {
  let markdown = ""
  for await (const chunk of abortableChatMessage(message, abortSignal)) markdown += chunk
  return { markdown }
}

function captureStaticChatFinishMessage(message: AgentChatMessage, capture: ChatFinishDeliveryCapture): void {
  const content = typeof message === "string"
    ? message
    : isTextChatMessage(message)
      ? message.text
      : typeof message === "object" && message !== null && "markdown" in message && typeof message.markdown === "string"
        ? message.markdown
        : undefined
  if (content === undefined) return
  capture.content = content.slice(0, 16 * 1024)
  capture.truncated = content.length > 16 * 1024
}

export async function settleChatFinishDeliveryCallbacks(
  callbacks: readonly ChatFinishDeliveryCallback[],
  capture: ChatFinishDeliveryCapture,
): Promise<void> {
  await Promise.allSettled(callbacks.map(callback => Promise.resolve().then(() => callback(capture))))
}

export async function deliverPrimaryChatReply(
  chat: AgentChatQueuedFinishExtension,
  deliver: () => Promise<void>,
): Promise<void> {
  try {
    await deliver()
  }
  catch (error) {
    const callback = chatFinishPrimaryReplyTrace(chat)
    if (callback) {
      await settleChatFinishDeliveryCallbacks([callback], {
        content: "",
        error: error instanceof Error ? error.message : String(error),
        truncated: false,
      })
    }
    throw error
  }
  const callback = chatFinishPrimaryReplyTrace(chat)
  if (callback) await settleChatFinishDeliveryCallbacks([callback], { content: "", truncated: false })
}

function captureStreamedChatFinishMessage(
  source: AsyncIterable<string>,
  capture: ChatFinishDeliveryCapture,
): AsyncIterable<string> {
  return {
    [Symbol.asyncIterator]() {
      const iterator = source[Symbol.asyncIterator]()
      return {
        async next() {
          const result = await iterator.next()
          if (result.done) return result
          const chunk = result.value
          if (capture.content.length < 16 * 1024) {
            const remaining = 16 * 1024 - capture.content.length
            capture.content += chunk.slice(0, remaining)
            if (chunk.length > remaining) capture.truncated = true
          }
          else if (chunk.length > 0) capture.truncated = true
          return result
        },
        async return() {
          return await iterator.return?.() ?? { done: true as const, value: undefined }
        },
        async throw(error?: unknown) {
          if (iterator.throw) return await iterator.throw(error)
          throw error
        },
      }
    },
  }
}

export async function flushChatFinishExtensionMessages(
  thread: Thread,
  chat: AgentChatQueuedFinishExtension,
  manualDelivery: ManualChatDeliveryState,
  waitUntil: AgentWaitUntil,
  finalDelivery?: "new-message" | "placeholder",
  abortSignal?: AbortSignal,
): Promise<void> {
  const messages = chat[chatFinishMessagesKey].splice(0)
  for (const [index, queued] of messages.entries()) {
    const callbacks = queued.directCallback ? [queued.directCallback, ...queued.callbacks] : queued.callbacks
    let message = formatChannelCitationMessage(queued.message)
    const capture: ChatFinishDeliveryCapture = { content: "", truncated: false }
    if (isAsyncIterable(message) && callbacks.length) {
      message = captureStreamedChatFinishMessage(message, capture)
    }
    else if (callbacks.length) captureStaticChatFinishMessage(message, capture)
    try {
      abortSignal?.throwIfAborted()
      if (queued.shouldSkip?.()) {
        capture.skipped = "Same text as the final reply."
        await settleChatFinishDeliveryCallbacks(callbacks, capture)
        continue
      }
      if (abortSignal && isAsyncIterable(message)) {
        message = manualDelivery.placeholder ? await collectAbortableChatMessage(message, abortSignal) : abortableChatMessage(message, abortSignal)
      }
      if (manualDelivery.placeholder) {
        if (isAsyncIterable(message)) {
          let markdown = ""
          for await (const chunk of message) markdown += chunk
          message = { markdown }
          abortSignal?.throwIfAborted()
        }
        const placeholder = manualDelivery.placeholder
        if (finalDelivery === "placeholder") {
          const deliveredToPlaceholder = await deliverToManualDeliveryPlaceholder(placeholder, message)
          if (deliveredToPlaceholder) {
            if (manualDelivery.placeholder === placeholder) manualDelivery.placeholder = undefined
            await settleChatFinishDeliveryCallbacks(callbacks, capture)
            continue
          }
          if (manualDelivery.placeholder === placeholder) manualDelivery.placeholder = undefined
          await postChatMessage(thread, message, abortSignal)
          await settleChatFinishDeliveryCallbacks(callbacks, capture)
          continue
        }
        if (finalDelivery === "new-message") {
          let posted = false
          try {
            await postChatMessage(thread, message, abortSignal)
            posted = true
          }
          catch (postError) {
            abortSignal?.throwIfAborted()
            if (!await replaceManualDeliveryPlaceholder(placeholder, message).catch(() => false)) throw postError
          }
          if (posted) {
            if (manualDelivery.placeholder === placeholder) manualDelivery.placeholder = undefined
            const placeholderCleanup = deleteManualDeliveryPlaceholder(placeholder).catch(() => undefined)
            manualDelivery.placeholderCleanup = placeholderCleanup
            try {
              waitUntil(placeholderCleanup.finally(() => {
                if (manualDelivery.placeholderCleanup === placeholderCleanup) manualDelivery.placeholderCleanup = undefined
              }))
            }
            catch {}
          }
          else if (manualDelivery.placeholder === placeholder) manualDelivery.placeholder = undefined
          await settleChatFinishDeliveryCallbacks(callbacks, capture)
          continue
        }
        let deliveredToPlaceholder = false
        const placeholderCleanup = (async () => {
          try {
            await deleteManualDeliveryPlaceholder(placeholder)
          } catch {
            abortSignal?.throwIfAborted()
            deliveredToPlaceholder = await replaceManualDeliveryPlaceholder(placeholder, message).catch(() => false)
            abortSignal?.throwIfAborted()
          }
          manualDelivery.placeholder = undefined
          abortSignal?.throwIfAborted()
        })()
        manualDelivery.placeholderCleanup = placeholderCleanup
        try {
          await placeholderCleanup
        } finally {
          if (manualDelivery.placeholderCleanup === placeholderCleanup) {
            manualDelivery.placeholderCleanup = undefined
          }
        }
        if (deliveredToPlaceholder) {
          await settleChatFinishDeliveryCallbacks(callbacks, capture)
          continue
        }
      }
      await postChatMessage(thread, message, abortSignal)
    }
    catch (error) {
      capture.error = error instanceof Error ? error.message : String(error)
      queued.onError?.()
      await settleChatFinishDeliveryCallbacks(callbacks, capture)
      // A failed automatic final reply must leave the queued finish-hook fallback deliverable.
      if (queued.continueOnError && index + 1 < messages.length && !abortSignal?.aborted) continue
      const skippedCapture: ChatFinishDeliveryCapture = {
        content: "",
        skipped: `Skipped after an earlier queued reply failed: ${capture.error}`,
        truncated: false,
      }
      for (const skipped of messages.slice(index + 1)) {
        const skippedCallbacks = skipped.directCallback ? [skipped.directCallback, ...skipped.callbacks] : skipped.callbacks
        await settleChatFinishDeliveryCallbacks(skippedCallbacks, skippedCapture)
      }
      throw error
    }
    await settleChatFinishDeliveryCallbacks(callbacks, capture)
  }
}

export async function skipChatFinishExtensionMessages(chat: AgentChatQueuedFinishExtension | undefined, error: unknown): Promise<void> {
  if (!chat) return
  const skipped = `Skipped before queued reply delivery: ${channelDeliveryError(error)}`
  for (const queued of chat[chatFinishMessagesKey].splice(0)) {
    const capture: ChatFinishDeliveryCapture = { content: "", skipped, truncated: false }
    captureStaticChatFinishMessage(queued.message, capture)
    const callbacks = queued.directCallback ? [queued.directCallback, ...queued.callbacks] : queued.callbacks
    await settleChatFinishDeliveryCallbacks(callbacks, capture)
  }
}

export function withChatFinishExtension<CALL_OPTIONS>(input: AgentRunInput<CALL_OPTIONS>, chat: AgentChatFinishExtension): AgentRunInput<CALL_OPTIONS> {
  return {
    ...input,
    context: {
      ...input.context,
      [CHAT_FINISH_EXTENSION_CONTEXT_KEY]: chat,
    },
  }
}

export function withAgentInvokerRunAnnotation(
  input: AgentChatMessageTriggerInput,
  invoker: AgentInvoker,
): AgentChatMessageTriggerInput {
  if (!input.run) return input
  const annotations = { ...input.run.annotations }
  delete annotations.triggeredBy
  const triggeredBy = agentInvokerLabel(invoker)
  return {
    ...input,
    run: {
      ...input.run,
      annotations: {
        ...(triggeredBy ? { triggeredBy } : {}),
        ...annotations,
      },
    },
  }
}

export async function enforceChatInvocationTimeout<T>(task: Promise<T>, timeout: number | undefined, abortController?: AbortController): Promise<T> {
  if (timeout === undefined) return await task
  let timeoutId: ReturnType<typeof setTimeout> | undefined
  let onAbort: (() => void) | undefined
  try {
    return await Promise.race([
      task,
      new Promise<never>((_resolve, reject) => {
        timeoutId = setTimeout(() => {
          const error = agentDiagnostics.AGENT_R0820({ message: `Chat invocation timed out after ${timeout}ms.` })
          abortController?.abort(error)
          reject(error)
        }, timeout)
        // A host restart interrupts the turn now, so the restart notice is posted before the process exits.
        if (isHostRestartedError(abortController?.signal.reason)) reject(abortController!.signal.reason)
        abortController?.signal.addEventListener("abort", onAbort = () => {
          if (isHostRestartedError(abortController.signal.reason)) reject(abortController.signal.reason)
        }, { once: true })
      }),
    ])
  } finally {
    if (timeoutId) clearTimeout(timeoutId)
    if (onAbort) abortController?.signal.removeEventListener("abort", onAbort)
  }
}

function isHostRestartedError(value: unknown): boolean {
  return getViteHubErrorShape(value)?.code === "HOST_RESTARTED"
}

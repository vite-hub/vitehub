/*
 * Delivery effects of message Channels: replies, files, links, and thread titles.
 * Owns: the reply effect that posts a run's final answer with its delivery artifacts, the title effect, and
 * `customTitleEffectChannels`, the set of Channels whose own title effect replaces the default one.
 * Invariants: `channelHasCustomTitleEffect()` reads only `customTitleEffectChannels`. `channelAdapter()` and
 * `agentChannelFromDefinition()` in `../channels.ts` add Channels to it.
 * Does not: define Channels, verify webhooks, or publish artifacts to a forge.
 */
import type { Adapter, CardElement, FileUpload } from "chat"
import { CHAT_FINISH_EXTENSION_CONTEXT_KEY } from "../chat-trigger.ts"
import {
  deliveryArtifactAttachments,
  deliveryArtifactMarkdownReferencePaths,
  normalizeDeliveryArtifactPath,
  publishedDeliveryArtifactsFromUnknown,
  rewriteDeliveryArtifactMarkdown,
} from "../delivery-artifacts.ts"
import { formatChannelCitationStream, formatChannelCitationText } from "../internal/channel-citations.ts"
import { channelDeliveryHandlers } from "../internal/channel-delivery-handlers.ts"
import {
  chatFinalReplyIntent,
  chatFinalReplyText,
  chatFinishDeliveryRegistrarKey,
  clearChatFinalReplyText,
  setChatFinalReplyText,
  setMessageChannelDeferredReplyTrace,
  type ChatFinishDeliveryRegistrar,
} from "../internal/chat-finish-delivery.ts"
import { postChannelReply } from "../internal/chat-reply.ts"
import {
  messageChannelReplyBody,
  setMessageChannelDeliveredReplyBody,
} from "../internal/message-channel-delivery-body.ts"
import { asUnknownBoundary, isRuntimeRecord } from "../internal/runtime-type.ts"
import { isAsyncIterable } from "../internal/stream-result.ts"
import type {
  AgentChannelDefinition,
  AgentChannelDeliveryEffectContext,
  AgentChannelDeliveryEffects,
  AgentChannelDeliveryReplyStream,
  AgentChatFinishExtension,
  AgentChatMessage,
  AgentRunInput,
  AgentRuntimeConfig,
  MaybePromise,
  MaybeResolvable,
  PublishedAgentDeliveryArtifact,
} from "../types.ts"
import { maybeString, resolveEffectOption } from "./values.ts"

export const customTitleEffectChannels: WeakSet<object> = new WeakSet<object>()

function chatFinishExtension(input: AgentRunInput): AgentChatFinishExtension | undefined {
  const value = isRuntimeRecord(input.context) ? input.context[CHAT_FINISH_EXTENSION_CONTEXT_KEY] : undefined
  return chatFinishExtensionFromUnknown(value)
}

function chatFinishExtensionFromUnknown(value: unknown): AgentChatFinishExtension | undefined {
  // SAFETY: The guarded sendMessage member establishes the extension contract used here.
  return isRuntimeRecord(value) && typeof value.sendMessage === "function"
    // SAFETY: The guarded sendMessage member establishes the extension contract used here.
    ? asUnknownBoundary(value) as AgentChatFinishExtension
    : undefined
}

export function normalizedDeliveryArtifactPath(path: string): string | undefined {
  try {
    return normalizeDeliveryArtifactPath(path)
  }
  catch {
    return
  }
}

function replyBodyWithLinkArtifacts(body: string | undefined, artifacts: readonly PublishedAgentDeliveryArtifact[]): string | undefined {
  const referencedPaths = new Set(deliveryArtifactMarkdownReferencePaths(body, artifacts))
  const links = artifacts.flatMap((artifact) => {
    const path = normalizedDeliveryArtifactPath(artifact.path)
    if (artifact.placement !== "link" || !artifact.url || (path && referencedPaths.has(path))) return []
    const label = (artifact.alt || artifact.path.split("/").pop() || artifact.path).replace(/[\r\n\[\]]+/g, " ").trim() || "Artifact"
    const url = artifact.url.replace(/[\r\n<>]+/g, "")
    return url ? [`[${label}](<${url}>)`] : []
  })
  if (!links.length) return body
  return body ? `${body}\n\n${links.join("\n")}` : links.join("\n")
}

export function deliveryArtifacts<TRuntimeConfig extends AgentRuntimeConfig>(
  context: AgentChannelDeliveryEffectContext<TRuntimeConfig>,
): PublishedAgentDeliveryArtifact[] {
  const artifacts = [
    ...(Array.isArray(context.effect.artifacts) ? context.effect.artifacts : []),
    ...(isRuntimeRecord(context.effect.payload) && Array.isArray(context.effect.payload.artifacts) ? context.effect.payload.artifacts : []),
  ]
  return publishedDeliveryArtifactsFromUnknown(artifacts)
}

function deliveryArtifactFilename(artifact: PublishedAgentDeliveryArtifact): string {
  return artifact.path.split("/").filter(Boolean).at(-1) || "artifact"
}

function arrayBufferContent(value: ArrayBuffer | Uint8Array | string): ArrayBuffer {
  if (value instanceof ArrayBuffer) return value
  const bytes = typeof value === "string" ? new TextEncoder().encode(value) : value
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return copy.buffer
}

async function deliveryArtifactFiles<TRuntimeConfig extends AgentRuntimeConfig>(
  context: AgentChannelDeliveryEffectContext<TRuntimeConfig>,
  artifacts: readonly PublishedAgentDeliveryArtifact[],
): Promise<FileUpload[]> {
  if (!context.workspace) return []
  const files: FileUpload[] = []
  for (const artifact of artifacts) {
    if (artifact.url || artifact.placement === "link") continue
    const path = normalizeDeliveryArtifactPath(artifact.path, "Delivery artifact path")
    const stat = await context.workspace.fs.stat(path).catch(() => undefined)
    if (stat && stat.type !== "file") continue
    const mediaType = artifact.mediaType || stat?.mediaType
    const content = await context.workspace.fs.readFile(path, { encoding: "binary" })
    // SAFETY: Workspace binary reads return one of the content representations accepted by arrayBufferContent.
    files.push({
      // SAFETY: Workspace binary reads return one of the content representations accepted by arrayBufferContent.
      data: arrayBufferContent(content as ArrayBuffer | Uint8Array | string),
      filename: deliveryArtifactFilename(artifact),
      ...(mediaType ? { mimeType: mediaType } : {}),
    })
  }
  return files
}

/** A Chat SDK card is a plain object with `type: "card"`. The adapter draws or rejects its children. */
function isCardElement(value: unknown): value is CardElement {
  return isRuntimeRecord(value) && value.type === "card" && Array.isArray(value.children)
}

async function messageChannelReplyEffect<TRuntimeConfig extends AgentRuntimeConfig>(
  context: AgentChannelDeliveryEffectContext<TRuntimeConfig>,
): Promise<void> {
  const artifacts = deliveryArtifacts(context)
  const attachments = deliveryArtifactAttachments(artifacts)
  const files = await deliveryArtifactFiles(context, artifacts)
  // SAFETY: The async-iterable guard establishes the reply-stream contract.
  const stream = isAsyncIterable(context.effect.payload)
    // SAFETY: The async-iterable guard establishes the reply-stream contract.
    ? formatChannelCitationStream(context.effect.payload as AgentChannelDeliveryReplyStream)
    : undefined
  if (stream && !artifacts.length) {
    const chat = context.finish
      ? chatFinishExtensionFromUnknown(context.finish.extensions.get("chat")) || chatFinishExtension(context.input)
      : undefined
    if (chat) {
      await chat.sendMessage(stream)
      // SAFETY: Chat finish extensions are created by the route boundary, which also owns the optional delivery registrar.
      const registrar = chat as AgentChatFinishExtension & ChatFinishDeliveryRegistrar
      if (registrar[chatFinishDeliveryRegistrarKey]) {
        setMessageChannelDeferredReplyTrace(context, callback => registrar[chatFinishDeliveryRegistrarKey]?.(stream, callback) ?? false)
      }
      return
    }
    // SAFETY: Channel adapter options resolve against this delivery-effect context.
    const adapter = context.channel.adapter
      // SAFETY: Channel adapter options resolve against this delivery-effect context.
      ? await resolveEffectOption(context.channel.adapter as MaybeResolvable<Adapter, AgentChannelDeliveryEffectContext<TRuntimeConfig>>, context)
      : undefined
    if (adapter && context.run?.threadId) {
      const threadId = context.run.threadId
      if (adapter.stream && await adapter.stream(threadId, stream) !== null) return
      let body = ""
      for await (const chunk of stream) body += chunk
      if (body) await postChannelReply(adapter, threadId, context.run.messageId, { markdown: body })
    }
    return
  }
  let body = messageChannelReplyBody(context)
  if (body !== undefined) body = formatChannelCitationText(body)
  // ViteHub posts the final text once. A finish hook reply with the same text is skipped.
  const originalFinalText = context.effect.intent === chatFinalReplyIntent ? undefined : chatFinalReplyText(context.context)
  const finalText = originalFinalText === undefined ? undefined : formatChannelCitationText(originalFinalText)
  const payload = context.effect.payload
  const card = isRuntimeRecord(payload) && isCardElement(payload.card) ? payload.card : undefined
  const textOnly = !artifacts.length && !card && (!isRuntimeRecord(payload) || (payload.attachments === undefined && payload.files === undefined))
  if (!stream && textOnly && finalText !== undefined && body?.trim() === finalText) {
    setMessageChannelDeliveredReplyBody(context, body)
    setMessageChannelDeferredReplyTrace(context, (callback) => {
      void callback({ content: finalText.slice(0, 16 * 1024), skipped: "Same text as the final reply.", truncated: finalText.length > 16 * 1024 }).catch(() => undefined)
      return true
    })
    return
  }
  if (stream) {
    for await (const chunk of stream) body = `${body || ""}${chunk}`
  }
  if (body !== undefined) body = formatChannelCitationText(body)
  body = rewriteDeliveryArtifactMarkdown(replyBodyWithLinkArtifacts(body, artifacts), artifacts)
  setMessageChannelDeliveredReplyBody(context, body)
  if (!body && !attachments.length && !files.length && !card) return
  const message: AgentChatMessage = card
    ? { card, ...(body ? { fallbackText: body } : {}), ...(files.length ? { files } : {}) }
    : {
        markdown: body || "",
        ...(attachments.length ? { attachments } : {}),
        ...(files.length ? { files } : {}),
      }
  const chat = context.finish
    ? chatFinishExtensionFromUnknown(context.finish.extensions.get("chat")) || chatFinishExtension(context.input)
    : undefined
  if (chat) {
    await chat.sendMessage(message)
    // SAFETY: Chat finish extensions are created by the route boundary, which also owns the optional delivery registrar.
    const registrar = chat as AgentChatFinishExtension & ChatFinishDeliveryRegistrar
    if (registrar[chatFinishDeliveryRegistrarKey]) {
      setMessageChannelDeferredReplyTrace(context, callback => registrar[chatFinishDeliveryRegistrarKey]?.(message, async (capture) => {
        if (context.effect.intent === chatFinalReplyIntent && body && !capture.error && !capture.skipped) setChatFinalReplyText(context.context, body.trim())
        else if (context.effect.intent === chatFinalReplyIntent && (capture.error || capture.skipped)) clearChatFinalReplyText(context.context)
        await callback(capture)
      }, {
        continueOnError: context.effect.intent === chatFinalReplyIntent,
        onError: context.effect.intent === chatFinalReplyIntent ? () => clearChatFinalReplyText(context.context) : undefined,
        shouldSkip: () => !stream && context.effect.intent !== chatFinalReplyIntent && textOnly && body?.trim() === formatChannelCitationText(chatFinalReplyText(context.context) ?? ""),
      }) ?? false)
    }
    return
  }
  const adapter = context.channel.adapter
    // SAFETY: Channel adapter options resolve against this delivery-effect context.
    ? await resolveEffectOption(context.channel.adapter as MaybeResolvable<Adapter, AgentChannelDeliveryEffectContext<TRuntimeConfig>>, context)
    : undefined
  if (adapter && context.run?.threadId) {
    try {
      await postChannelReply(adapter, context.run.threadId, context.run.messageId, message)
    }
    catch (error) {
      if (context.effect.intent === chatFinalReplyIntent) clearChatFinalReplyText(context.context)
      throw error
    }
    if (context.effect.intent === chatFinalReplyIntent && body) setChatFinalReplyText(context.context, body.trim())
  }
}

function titleEffectPayloadTitle(value: unknown): string | undefined {
  const title = typeof value === "string" ? value : isRuntimeRecord(value) ? value.title : undefined
  return typeof title === "string" ? maybeString(title.trim()) : undefined
}

type ThreadTitleAdapter = Adapter & {
  setThreadTitle?: (threadId: string, title: string) => MaybePromise<unknown>
}

type AssistantTitleAdapter = Adapter & {
  setAssistantTitle?: (channelId: string, threadTs: string, title: string) => MaybePromise<unknown>
}

export function adapterSetThreadTitle(adapter: Adapter | undefined): NonNullable<ThreadTitleAdapter["setThreadTitle"]> | undefined {
  // SAFETY: The optional member is probed before it is called.
  const setThreadTitle = (adapter as ThreadTitleAdapter | undefined)?.setThreadTitle
  return typeof setThreadTitle === "function" ? setThreadTitle.bind(adapter) : undefined
}

function adapterSetAssistantTitle(adapter: Adapter | undefined) {
  // SAFETY: The optional member is probed before it is called.
  const setAssistantTitle = (adapter as AssistantTitleAdapter | undefined)?.setAssistantTitle
  return typeof setAssistantTitle === "function" ? setAssistantTitle.bind(adapter) : undefined
}

async function messageChannelTitleAdapter<TRuntimeConfig extends AgentRuntimeConfig>(
  context: AgentChannelDeliveryEffectContext<TRuntimeConfig>,
): Promise<Adapter | undefined> {
  // SAFETY: Channel adapter options resolve against this delivery-effect context.
  return context.channel.adapter
    // SAFETY: Channel adapter options resolve against this delivery-effect context.
    ? await resolveEffectOption(context.channel.adapter as MaybeResolvable<Adapter, AgentChannelDeliveryEffectContext<TRuntimeConfig>>, context)
    : undefined
}

export async function messageChannelSupportsTitleEffect<TRuntimeConfig extends AgentRuntimeConfig>(
  context: AgentChannelDeliveryEffectContext<TRuntimeConfig>,
): Promise<boolean> {
  if (!context.run?.threadId) return false
  const adapter = await messageChannelTitleAdapter(context)
  return Boolean(adapterSetThreadTitle(adapter) || adapterSetAssistantTitle(adapter))
}

export function channelHasCustomTitleEffect<TRuntimeConfig extends AgentRuntimeConfig>(
  channel: AgentChannelDefinition<TRuntimeConfig>,
): boolean {
  const titleEffect = channel[channelDeliveryHandlers]?.title
  return customTitleEffectChannels.has(channel)
    || Boolean(titleEffect && titleEffect !== messageChannelTitleEffect)
}

async function messageChannelTitleEffect<TRuntimeConfig extends AgentRuntimeConfig>(
  context: AgentChannelDeliveryEffectContext<TRuntimeConfig>,
): Promise<void> {
  const title = titleEffectPayloadTitle(context.effect.payload)
  if (!title || !context.run?.threadId) return
  const adapter = await messageChannelTitleAdapter(context)
  const setThreadTitle = adapterSetThreadTitle(adapter)
  if (setThreadTitle) {
    await setThreadTitle(context.run.threadId, title)
    return
  }
  const setAssistantTitle = adapterSetAssistantTitle(adapter)
  if (adapter && setAssistantTitle) {
    await setAssistantTitle(adapter.channelIdFromThreadId(context.run.threadId), context.run.threadId, title)
  }
}

export function messageChannelDeliveryEffects<TRuntimeConfig extends AgentRuntimeConfig>(
  effects: AgentChannelDeliveryEffects<TRuntimeConfig> | undefined,
): AgentChannelDeliveryEffects<TRuntimeConfig> {
  return {
    ...effects,
    reply: effects?.reply ?? messageChannelReplyEffect,
    title: effects?.title ?? messageChannelTitleEffect,
  }
}

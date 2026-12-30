import type { PrepareStepFunction, PrepareStepResult, ToolSet, UserModelMessage } from "ai"

import type { AgentInvocationControlOutcome } from "../agent-invocation.ts"
import { getMessageText, isAttachmentPart } from "../messages.ts"
import type { AgentRunInput } from "../types.ts"
import { registerAgentInvocationInputHandler } from "./agent-invocation-control.ts"
import { chatContextModelText } from "./chat-message-header.ts"

interface PendingSteering {
  messages: UserModelMessage[]
  settle: (outcome: AgentInvocationControlOutcome) => void
}

export interface ModelSteering {
  /** Ends steering for this Invocation. Input that no step has read yet is reported as unavailable. */
  close: () => void
  /** Gives text to the next model step as user messages, such as the context of a plugin hook. */
  inject: (texts: string[]) => void
  /** Wraps the caller's `prepareStep` so each model step first reads the steering that arrived since the last one. */
  prepareStep: (prepareStep: unknown) => PrepareStepFunction<ToolSet>
}

export interface ModelSteeringOptions {
  acceptedSteering?: (texts: string[]) => void
  /** Takes steering text, as plugin `UserPromptSubmit` hooks do: denies it, or gives context to send after it. */
  review?: (text: string) => Promise<{ denied: string } | { context: string[] }>
}

/** Why a Driver cannot add input to an active turn as text. */
export type AgentSteeringInputIssue =
  /** The input has an image, audio or file part. Drivers steer with text only. */
  | "attachments"
  /** The input has no user text, for example only a chat message header. */
  | "empty"
  /** The input has a part that is neither text, chat context, nor an attachment. */
  | "unsupported-parts"

/**
 * Reads steering input as the text that a Driver adds to the active turn. Chat context parts, such as
 * the sender header of a group chat message, become their model text, each on its own line before the
 * message text, as in the first prompt.
 */
export function agentSteeringInput(input: AgentRunInput): { text: string } | { issue: AgentSteeringInputIssue } {
  const messages = input.messages ?? (Array.isArray(input.prompt) ? input.prompt : input.message && typeof input.message !== "string" ? [input.message] : [])
  const parts = messages.flatMap(message => Array.isArray(message.parts) ? message.parts : [undefined])
  if (parts.some(part => part && isAttachmentPart(part))) return { issue: "attachments" }
  if (parts.some(part => !part || (part.type !== "text" && chatContextModelText(part) === undefined))) return { issue: "unsupported-parts" }
  if (typeof input.prompt === "string") return input.prompt.trim() ? { text: input.prompt } : { issue: "empty" }
  if (typeof input.message === "string") return input.message.trim() ? { text: input.message } : { issue: "empty" }
  if (!messages.some(message => getMessageText(message).trim())) return { issue: "empty" }
  return {
    text: messages.map(message => [
      ...message.parts.map(part => part.type === "text" ? undefined : chatContextModelText(part)),
      getMessageText(message),
    ].filter(Boolean).join("\n")).join("\n\n"),
  }
}

/**
 * Lets a running model loop take steering input. A step that starts after the input arrives sends it
 * to the model as a user message, and the caller learns it was accepted only then. Without an Invocation ID,
 * only `inject` adds messages.
 */
export function openModelSteering(invocationId: string | undefined, { acceptedSteering, review }: ModelSteeringOptions = {}): ModelSteering {
  const pending: PendingSteering[] = []
  const injected: Array<{ index: number, message: UserModelMessage }> = []
  let closed = false
  const unregister = invocationId === undefined ? () => {} : registerAgentInvocationInputHandler(invocationId, {
    async sendInput(input, { mode }) {
      if (mode !== "steer") return "unsupported"
      const steering = agentSteeringInput(input)
      if ("issue" in steering) return { outcome: "unsupported", reason: steering.issue }
      const text = steering.text.trim()
      if (closed) return "unavailable"
      const reviewed = await review?.(text) ?? { context: [] }
      if ("denied" in reviewed) return { outcome: "unsupported", reason: reviewed.denied }
      if (closed) return "unavailable"
      return await new Promise<AgentInvocationControlOutcome>((settle) => {
        const texts = [text, ...reviewed.context]
        pending.push({
          messages: texts.map(content => ({ content, role: "user" })),
          settle(outcome) {
            if (outcome === "accepted") acceptedSteering?.(texts)
            settle(outcome)
          },
        })
      })
    },
    get support() { return { steer: !closed } },
  })
  return {
    close() {
      if (closed) return
      closed = true
      unregister()
      for (const entry of pending.splice(0)) entry.settle("unavailable")
    },
    inject(texts) {
      if (texts.length && !closed) pending.push({ messages: texts.map(content => ({ content, role: "user" })), settle: () => {} })
    },
    prepareStep(prepareStep) {
      return async (options) => {
        let messages = options.messages
        let nextIndex = 0
        for (const entry of injected) {
          let index = Math.max(nextIndex, entry.index)
          for (; index < messages.length; index++) {
            const message = messages[index]!
            if (message.role !== "user") continue
            const text = typeof message.content === "string"
              ? message.content
              : message.content.map(part => part.type === "text" ? part.text : "").join("")
            if (text === entry.message.content) break
          }
          if (index < messages.length) {
            nextIndex = index + 1
          }
          else {
            if (messages === options.messages) messages = [...messages]
            messages.splice(entry.index, 0, entry.message)
            nextIndex = entry.index + 1
          }
        }
        const arrived = closed ? [] : pending.splice(0)
        for (const message of arrived.flatMap(entry => entry.messages)) {
          if (messages === options.messages) messages = [...messages]
          injected.push({ index: messages.length, message })
          messages.push(message)
        }
        let result: PrepareStepResult<ToolSet>
        try {
          result = typeof prepareStep === "function"
            // SAFETY: Agent call settings pass the caller's AI SDK prepareStep through unchanged.
            ? await (prepareStep as PrepareStepFunction<ToolSet>)({ ...options, messages })
            : undefined
        }
        catch (error) {
          for (const entry of arrived) entry.settle("unavailable")
          throw error
        }
        for (const entry of arrived) entry.settle("accepted")
        if (messages === options.messages) return result
        return { ...result, messages: result?.messages ?? messages }
      }
    },
  }
}

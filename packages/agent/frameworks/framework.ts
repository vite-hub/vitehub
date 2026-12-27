import type { ChatStatus, UIMessage } from "ai"

import type { AgentChatReactiveInit } from "../src/internal/chat-client.ts"
import type {
  AgentInvocationInputs,
  AgentInvocationSnapshot,
  AgentInvocationsInputs,
  AgentInvocationsSnapshot,
} from "../src/internal/invocation-client.ts"
import type { AgentChatData } from "../src/messages.ts"

export interface ChatView {
  readonly data: AgentChatData
  readonly invocationId: string | undefined
  readonly messages: UIMessage[]
  sendMessage: (message: { text: string }) => Promise<void>
  readonly status: ChatStatus
  stop: () => Promise<void>
}

export interface ListView extends AgentInvocationsSnapshot {
  loadMore: () => Promise<unknown>
  refresh: () => Promise<unknown>
  stop: () => void
}

export interface DetailView extends AgentInvocationSnapshot {
  refresh: () => Promise<unknown>
  stop: () => void
}

export interface Loading {
  immediate?: boolean
  watch?: boolean
}
export type ListProps = AgentInvocationsInputs & Loading
export type DetailProps = AgentInvocationInputs & Loading

export interface Mounted<View, Props> {
  update: (props: Props) => void
  unmount: () => void
  view: View
}

export interface Framework {
  chat: (agent: string, options: AgentChatReactiveInit) => Mounted<ChatView, AgentChatReactiveInit>
  invocation: (props: DetailProps) => Mounted<DetailView, DetailProps>
  invocations: (props: ListProps) => Mounted<ListView, ListProps>
  name: "react" | "svelte" | "vue"
}

export interface ServerFramework {
  name: Framework["name"]
  render: (page: { chat: AgentChatReactiveInit, list: ListProps }) => Promise<string>
}

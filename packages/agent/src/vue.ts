import { useChat as useAiChat } from "@ai-sdk/vue"
import { computed, onScopeDispose, shallowRef, toValue, watch } from "vue"

import { agentChatData, agentChatStatus, createAgentChatClient } from "./internal/chat-client.ts"

import type { UseChatHelpers } from "@ai-sdk/vue"
import type { UIMessage } from "ai"
import type { ViteHubAgentName } from "./agent-names.ts"
import type { AgentChatClientInstance, AgentChatInit, AgentChatReactiveInit, AgentClient } from "./internal/chat-client.ts"
import type { AgentChatData } from "./messages.ts"
import type { ComputedRef, MaybeRefOrGetter } from "vue"

export type { AgentChatInit, AgentChatReactiveInit, AgentClient } from "./internal/chat-client.ts"

export interface AgentChatHelpers<UI_MESSAGE extends UIMessage> extends UseChatHelpers<UI_MESSAGE> {
  readonly data: ComputedRef<AgentChatData>
  readonly invocationId: ComputedRef<string | undefined>
}

/** The Agent named by its file in `server/agents`. A name that no Agent Definition has fails the type check. */
export function useAgent(name: ViteHubAgentName): { readonly name: ViteHubAgentName } {
  return { name }
}

export function useChat<UI_MESSAGE extends UIMessage = UIMessage>(
  agent: AgentClient,
  options?: AgentChatInit<UI_MESSAGE>,
): AgentChatHelpers<UI_MESSAGE>
export function useChat<UI_MESSAGE extends UIMessage = UIMessage>(
  agent: AgentClient,
  options: MaybeRefOrGetter<AgentChatReactiveInit<UI_MESSAGE>>,
): AgentChatHelpers<UI_MESSAGE>
export function useChat<UI_MESSAGE extends UIMessage = UIMessage>(
  agent: AgentClient,
  options: AgentChatInit<UI_MESSAGE> | MaybeRefOrGetter<AgentChatReactiveInit<UI_MESSAGE>> = {},
): AgentChatHelpers<UI_MESSAGE> {
  const initialOptions = toValue(options)
  const constructorOptions = shallowRef(initialOptions)
  let chat!: UseChatHelpers<UI_MESSAGE>
  const client: AgentChatClientInstance<UI_MESSAGE> = createAgentChatClient(agent, initialOptions, () => ({
    get id() {
      return chat.id.value
    },
    get messages() {
      return chat.messages.value
    },
    set messages(messages) {
      chat.messages.value = messages
    },
    resumeStream: () => chat.resumeStream(),
    get status() {
      return chat.status.value
    },
    stop: () => chat.stop(),
  }))
  const state = shallowRef(client.getSnapshot())
  const unsubscribe = client.subscribe(() => {
    state.value = client.getSnapshot()
  })
  chat = useAiChat<UI_MESSAGE>(() => client.init(constructorOptions.value))
  watch(() => toValue(options), (next) => {
    if (client.update(next)) constructorOptions.value = next
  })
  const unmount = client.mount()
  onScopeDispose(() => {
    unmount()
    unsubscribe()
  }, true)

  return {
    ...chat,
    status: computed(() => agentChatStatus(state.value, chat.status.value)),
    stop: client.stop,
    data: computed(() => agentChatData(state.value, chat.messages.value)),
    invocationId: computed(() => state.value.invocationId),
  }
}

export type { UseChatHelpers } from "@ai-sdk/vue"
export type { ViteHubAgentName } from "./agent-names.ts"
export { useAgentInvocation, useAgentInvocations } from "./invocations-vue.ts"
export type {
  AgentInvocationDetailResult,
  AgentInvocationRequester,
  AgentInvocationRequestOptions,
  UseAgentInvocationOptions,
  UseAgentInvocationReturn,
  UseAgentInvocationsOptions,
  UseAgentInvocationsReturn,
} from "./invocations-vue.ts"

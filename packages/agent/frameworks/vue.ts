import { createSSRApp, effectScope, h, shallowReactive } from "vue"
import { renderToString } from "vue/server-renderer"

import { useAgent, useAgentInvocation, useAgentInvocations, useChat } from "../src/vue.ts"

import type { Framework, Mounted, ServerFramework } from "./framework.ts"

function mount<View, Props extends object>(initial: Props, setup: (props: () => Props) => View): Mounted<View, Props> {
  const props = shallowReactive({ ...initial })
  const scope = effectScope()
  const view = scope.run(() => setup(() => props))!
  return {
    unmount: () => scope.stop(),
    update(next) {
      for (const key of Object.keys(props)) {
        if (!(key in next)) Reflect.deleteProperty(props, key)
      }
      Object.assign(props, next)
    },
    view,
  }
}

export const vue: Framework = {
  chat: (agent, options) => mount(options, (props) => {
    const chat = useChat(useAgent(agent), () => ({ ...props() }))
    return {
      get data() { return chat.data.value },
      get invocationId() { return chat.invocationId.value },
      get messages() { return chat.messages.value },
      sendMessage: message => chat.sendMessage(message),
      get status() { return chat.status.value },
      stop: chat.stop,
    }
  }),
  invocation: (initial) => mount(initial, (props) => {
    const detail = useAgentInvocation(() => props().id, {
      ...initial,
      baseURL: () => props().baseURL ?? "/api/invocations",
      pollInterval: () => props().pollInterval ?? false,
    })
    return {
      get error() { return detail.error.value },
      get invocation() { return detail.invocation.value },
      get isLoading() { return detail.isLoading.value },
      get observations() { return detail.observations.value },
      refresh: detail.refresh,
      stop: detail.stop,
    }
  }),
  invocations: (initial) => mount(initial, (props) => {
    const list = useAgentInvocations({
      ...initial,
      baseURL: () => props().baseURL ?? "/api/invocations",
      pollInterval: () => props().pollInterval ?? false,
      query: () => props().query ?? {},
    })
    return {
      get cursor() { return list.cursor.value },
      get error() { return list.error.value },
      get invocations() { return list.invocations.value },
      get isLoading() { return list.isLoading.value },
      get isLoadingMore() { return list.isLoadingMore.value },
      get loadMoreError() { return list.loadMoreError.value },
      get remainingStatuses() { return list.remainingStatuses.value },
      loadMore: list.loadMore,
      refresh: list.refresh,
      stop: list.stop,
    }
  }),
  name: "vue",
}

export const vueServer: ServerFramework = {
  name: "vue",
  render: page => renderToString(createSSRApp({
    setup() {
      const chat = useChat(useAgent("support"), page.chat)
      const list = useAgentInvocations(page.list)
      return () => h("p", [chat.messages.value.length, " messages, ", list.invocations.value.length, " invocations"])
    },
  })),
}

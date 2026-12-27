import { flushSync, mount as mountComponent, unmount } from "svelte"

import { useAgent, useAgentInvocation, useAgentInvocations, useChat } from "../src/svelte.svelte.ts"
import Host from "./Host.svelte"

import type { Framework, Mounted } from "./framework.ts"

function mount<View, Props>(initial: Props, setup: (props: () => Props) => View): Mounted<View, Props> {
  let props = $state.raw(initial)
  let view!: View
  const component = mountComponent(Host, {
    props: {
      setup() {
        view = setup(() => props)
      },
    },
    target: document.createElement("div"),
  })
  flushSync()
  return {
    unmount() {
      void unmount(component)
      flushSync()
    },
    update(next) {
      props = next
      flushSync()
    },
    view,
  }
}

export const svelte: Framework = {
  chat: (agent, options) => mount(options, props => useChat(useAgent(agent), props)),
  invocation: initial => mount(initial, props => useAgentInvocation(() => props().id, {
    ...initial,
    baseURL: () => props().baseURL ?? "/api/invocations",
    pollInterval: () => props().pollInterval ?? false,
  })),
  invocations: initial => mount(initial, props => useAgentInvocations({
    ...initial,
    baseURL: () => props().baseURL ?? "/api/invocations",
    pollInterval: () => props().pollInterval ?? false,
    query: () => props().query ?? {},
  })),
  name: "svelte",
}

import { render } from "svelte/server"

import { useAgent, useAgentInvocations, useChat } from "../src/svelte.svelte.ts"
import Host from "./Host.svelte"

import type { ServerFramework } from "./framework.ts"

export const svelteServer: ServerFramework = {
  name: "svelte",
  async render(page) {
    const { body } = render(Host, {
      props: {
        setup() {
          const chat = useChat(useAgent("support"), page.chat)
          const list = useAgentInvocations(page.list)
          return () => `${chat.messages.length} messages, ${list.invocations.length} invocations`
        },
      },
    })
    return body.replaceAll(/<!--.*?-->/g, "")
  },
}

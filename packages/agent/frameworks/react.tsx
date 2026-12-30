import { StrictMode } from "react"
import { flushSync } from "react-dom"
import { createRoot } from "react-dom/client"
import { renderToString } from "react-dom/server"

import { useAgent, useAgentInvocation, useAgentInvocations, useChat } from "../src/react.ts"

import type { Framework, Mounted, ServerFramework } from "./framework.ts"

function mount<View, Props>(initial: Props, useView: (props: Props) => View): Mounted<View, Props> {
  let current!: View
  function Probe({ props }: { props: Props }) {
    current = useView(props)
    return null
  }
  const root = createRoot(document.createElement("div"))
  const render = (props: Props) => flushSync(() => root.render(<StrictMode><Probe props={props} /></StrictMode>))
  render(initial)
  return {
    unmount: () => flushSync(() => root.unmount()),
    update: render,
    // SAFETY: Each key of the view is read from the last render when a test reads it.
    view: new Proxy({}, { get: (_, key) => current[key as keyof View] }) as View,
  }
}

export const react: Framework = {
  chat: (agent, options) => mount(options, props => useChat(useAgent(agent), props)),
  invocation: initial => mount(initial, ({ id, ...options }) => useAgentInvocation(id, options)),
  invocations: initial => mount(initial, useAgentInvocations),
  name: "react",
}

function Page({ page }: { page: Parameters<ServerFramework["render"]>[0] }) {
  const chat = useChat(useAgent("support"), page.chat)
  const list = useAgentInvocations(page.list)
  return <p>{chat.messages.length} messages, {list.invocations.length} invocations</p>
}

export const reactServer: ServerFramework = {
  name: "react",
  render: async page => renderToString(<Page page={page} />).replaceAll("<!-- -->", ""),
}

export { mount, Page }

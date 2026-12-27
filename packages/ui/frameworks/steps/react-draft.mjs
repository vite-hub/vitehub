import { createElement } from "react"
import { flushSync } from "react-dom"
import { createRoot } from "react-dom/client"
import { useComments } from "../.generated/react/components/vitehub/comments/state.ts"

export async function sendDraft() {
  let state
  let submitted
  const client = {
    threads: [],
    status: "ready",
    async create({ body, mentions }) {
      submitted = { body, mentions }
      return { id: "created" }
    },
  }
  function Probe() {
    state = useComments({ autoStart: false, client, subject: { kind: "page", id: "/" } })
    return state.draft?.body
  }

  const container = document.createElement("div")
  const root = createRoot(container)
  try {
    flushSync(() => root.render(createElement(Probe)))
    flushSync(() => state.startDraft("page"))
    flushSync(() => {
      state.draft.body = "Hello @cy"
      state.draft.mentions = ["cy"]
    })
    const rendered = container.textContent
    await state.send()
    return { rendered, submitted }
  } finally {
    root.unmount()
  }
}

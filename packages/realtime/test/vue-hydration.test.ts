// @vitest-environment happy-dom
import { Editor } from "@tiptap/core"
import { createApp, createSSRApp, defineComponent, h, nextTick, onMounted, onScopeDispose, ref } from "vue"
import { renderToString } from "vue/server-renderer"
import { afterEach, expect, it, onTestFinished, vi } from "vitest"

import { useRealtimeTiptap } from "../src/vue.ts"
import { FakeSocket } from "./client-socket.ts"

vi.mock("@vite-hub/auth/vue", () => ({
  useUserSession: () => ({ user: ref(null) }),
}))

afterEach(() => {
  FakeSocket.sockets = []
  vi.useRealTimers()
  vi.unstubAllGlobals()
  document.body.innerHTML = ""
  vi.restoreAllMocks()
})

it("hydrates the status that the server rendered, then connects after mount", async () => {
  const App = defineComponent({
    setup() {
      const { status } = useRealtimeTiptap("docs", "guides/a.md")
      return () => h("p", `Realtime: ${status.value}`)
    },
  })
  vi.stubGlobal("WebSocket", FakeSocket)
  vi.useFakeTimers()
  const browserWindow = globalThis.window
  vi.stubGlobal("window", undefined)
  const html = await renderToString(createSSRApp(App))
  vi.stubGlobal("window", browserWindow)
  expect(html).toBe("<p>Realtime: disconnected</p>")

  const container = document.createElement("div")
  container.innerHTML = html
  document.body.append(container)
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
  const app = createSSRApp(App)
  app.mount(container)
  expect(warn.mock.calls.flat().map(String).filter(line => /hydration/i.test(line))).toEqual([])

  await nextTick()
  expect(container.textContent).toBe("Realtime: connecting")
  const joining = FakeSocket.sockets.find(socket => new URL(socket.url).searchParams.has("clientId"))!
  joining.onclose?.({ code: 1006, reason: "" })
  await Promise.resolve()
  await nextTick()
  expect(container.textContent).toBe("Realtime: disconnected")
  vi.advanceTimersByTime(2_500)
  await nextTick()
  expect(container.textContent).toBe("Realtime: connecting")
  FakeSocket.sockets.at(-1)!.open()
  await nextTick()
  expect(container.textContent).toBe("Realtime: connected")
  app.unmount()
})

it("constructs an editor from extensions captured during component setup", () => {
  vi.stubGlobal("WebSocket", FakeSocket)
  let editor: Editor | undefined
  const App = defineComponent({
    setup() {
      const realtime = useRealtimeTiptap("docs", "guides/a.md")
      const options = { extensions: realtime.extensions.value }
      expect(realtime.status.value).toBe("disconnected")
      onMounted(() => { editor = new Editor(options) })
      onScopeDispose(() => editor?.destroy())
      return () => h("div")
    },
  })
  const app = createApp(App)
  onTestFinished(() => app.unmount())
  app.mount(document.createElement("div"))
  expect(editor?.schema.topNodeType.name).toBe("doc")
})

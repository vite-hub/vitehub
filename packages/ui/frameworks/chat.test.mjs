import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { after, test } from "node:test"
import { fileURLToPath } from "node:url"
import { act, createElement } from "react"
import { createServer } from "vite"
import { generate } from "./generate.ts"

generate()

const root = fileURLToPath(new URL("./", import.meta.url))
const { Window } = createRequire(new URL("../package.json", import.meta.url))("happy-dom")
const window = new Window()
const { cancelAnimationFrame, document, getComputedStyle, HTMLElement, MutationObserver, requestAnimationFrame, ResizeObserver } = window
Object.assign(globalThis, { cancelAnimationFrame, document, getComputedStyle, HTMLElement, IS_REACT_ACT_ENVIRONMENT: true, MutationObserver, requestAnimationFrame, ResizeObserver, window })
const { createRoot } = await import("react-dom/client")
const server = await createServer({
  appType: "custom",
  configFile: false,
  logLevel: "error",
  optimizeDeps: { noDiscovery: true },
  oxc: { jsx: { importSource: "react", runtime: "automatic" } },
  resolve: { alias: [{ find: /^@vite-hub\/ui\/(.+)\/(core|string-core)$/, replacement: `${root}../src/$1-$2.ts` }, { find: /^@vite-hub\/ui\/([^/]+)$/, replacement: `${root}../src/$1.ts` }] },
  root,
  server: { middlewareMode: true, ws: false },
})
const { Chat } = await server.ssrLoadModule("/.generated/react/components/vitehub/chat/index.ts")
after(() => server.close())

const size = 40
const text = (id, value) => ({ id, parts: [{ text: value, type: "text" }], role: id.startsWith("u") ? "user" : "assistant" })
const history = Array.from({ length: size }, (_, index) => text(`${index % 2 ? "a" : "u"}${index}`, `Message ${index}`))

async function mountChat(App) {
  const container = document.body.appendChild(document.createElement("div"))
  const view = createRoot(container)
  let props = { draft: "", label: "v1", messages: history, status: "ready" }
  const change = async (next) => {
    props = { ...props, ...next }
    await act(async () => view.render(createElement(App, props)))
  }
  await change({})
  return { change, container, texts: () => [...container.querySelectorAll("[data-test]")].map(node => node.textContent) }
}

for (const slot of ["actions", "message"]) {
  test(`React Chat with a stable ${slot} slot renders only the message that changed`, async () => {
    const rendered = new Set()
    const stable = ({ message }) => {
      rendered.add(message.id)
      return createElement("span", { "data-test": "" }, message.parts[0].text)
    }
    const { change, container, texts } = await mountChat(({ draft, messages, status }) => createElement(Chat, {
      [slot]: stable, composer: createElement("textarea", { readOnly: true, value: draft }), messages, status,
    }))
    const since = async (next) => {
      rendered.clear()
      await change(next)
      return [...rendered]
    }

    assert.deepEqual(await since({ draft: "typed" }), [])
    assert.equal(container.querySelector("textarea").value, "typed")

    const streamed = [...history, text("a-new", "Be")]
    assert.ok(!(await since({ messages: streamed, status: "streaming" })).includes("a3"))
    const grown = [...history, text("a-new", "Because")]
    assert.deepEqual(await since({ messages: grown }), ["a-new"])
    assert.equal(texts().at(-1), "Because")

    const edited = grown.with(3, text("a3", "Edited"))
    assert.deepEqual(await since({ messages: edited }), ["a3"])
    assert.equal(texts()[3], "Edited")
  })

  test(`React Chat with an inline ${slot} slot shows the current app state in every message`, async () => {
    const { change, texts } = await mountChat(({ label, messages, status }) => createElement(Chat, {
      [slot]: ({ message }) => createElement("span", { "data-test": "" }, `${label} ${message.id}`), messages, status,
    }))
    assert.deepEqual(texts(), history.map(message => `v1 ${message.id}`))
    await change({ label: "v2" })
    assert.deepEqual(texts(), history.map(message => `v2 ${message.id}`))
  })
}

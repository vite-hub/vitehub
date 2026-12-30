// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils"
import { defineComponent, h, reactive } from "vue"
import { afterEach, describe, expect, it, vi } from "vitest"

import ConsoleDocumentPreview from "../src/console/runtime/components/console-document-preview.vue"

import type { ConsoleDocumentPreview as PreviewToken, ConsoleDocumentsClient } from "../src/console/runtime/client/documents"
import type { ConsoleBlockTarget, ConsolePreviewDocument } from "../src/console/runtime/client/preview"

const document: { body: { innerHTML: string }, querySelector(selector: string): unknown } = Reflect.get(globalThis, "document")
interface SubmittedForm { target: string, isConnected: boolean, querySelector(selector: string): { value: string } | null }
const formPrototype: { submit(): void } = Reflect.get(Reflect.get(globalThis, "HTMLFormElement"), "prototype")

interface TabItem { label?: string, name?: string, value: string }
const UTabs = defineComponent({
  props: { items: { type: Array as () => TabItem[], required: true }, modelValue: String },
  emits: ["update:modelValue"],
  setup: (props, { emit }) => () => h("div", { role: "tablist" }, props.items.map(item =>
    h("button", { role: "tab", "aria-selected": String(item.value === props.modelValue), onClick: () => emit("update:modelValue", item.value) }, item.label ?? item.name))),
})

const stubs = { UBadge: true, UTabs, UTooltip: { template: "<slot />" }, UIcon: true }

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((done, fail) => {
    resolve = done
    reject = fail
  })
  return { promise, resolve, reject }
}

const expiresAt = () => new Date(Date.now() + 15 * 60_000).toISOString()
const tokenOf = (token: string): PreviewToken => ({ parameter: "vitehub-content-preview", token, expiresAt: expiresAt() })
const post = (title: string): ConsolePreviewDocument => ({ collection: "posts", id: "hello", data: { title }, body: "# Hi" })

const submitted: Array<{ target: string, value: unknown, connected: boolean }> = []
afterEach(() => {
  submitted.splice(0)
  vi.restoreAllMocks()
  vi.useRealTimers()
  document.body.innerHTML = ""
})

function setup(tokens: Array<Promise<PreviewToken>>, view: "draft" | "published" = "draft", textFields: string[] = [], url = "https://site.test/blog/hello") {
  vi.spyOn(formPrototype, "submit").mockImplementation(function (this: SubmittedForm) {
    const input = this.querySelector("input")
    submitted.push({ target: this.target, value: JSON.parse(input?.value ?? "null"), connected: this.isConnected })
  })
  const preview = vi.fn<(collection: string, id: string) => Promise<PreviewToken>>()
  for (const token of tokens) preview.mockReturnValueOnce(token)
  const client = { preview } as unknown as ConsoleDocumentsClient
  const state = reactive<{ view: "draft" | "published", reloads: number, document: ConsolePreviewDocument, block?: ConsoleBlockTarget }>({ view, reloads: 0, document: post("First") })
  const Host = defineComponent(() => () => h(ConsoleDocumentPreview, {
    client,
    collection: { name: "posts", kind: "documents" },
    documentId: "hello",
    url: new URL(url),
    document: state.document,
    textFields,
    local: false,
    block: state.block,
    reloads: state.reloads,
    overlay: false,
    view: state.view,
    "onUpdate:view": (next: "draft" | "published") => (state.view = next),
    viewport: "desktop",
  }))
  const wrapper = mount(Host, { attachTo: "body", global: { stubs } })
  return { wrapper, preview, state }
}

function frames(wrapper: ReturnType<typeof setup>["wrapper"]) {
  return wrapper.findAll("iframe").map(frame => ({
    name: frame.attributes("name")!,
    src: frame.attributes("src"),
    visible: !frame.classes().includes("invisible"),
  }))
}

async function load(wrapper: ReturnType<typeof setup>["wrapper"], name: string) {
  const element = wrapper.get(`iframe[name="${name}"]`).element
  Object.defineProperty(element, "contentWindow", { configurable: true, value: { location: { href: "https://site.test/blog/hello", origin: "https://elsewhere.test" } } })
  element.dispatchEvent(new Event("load"))
  await flushPromises()
}

const loading = (wrapper: ReturnType<typeof setup>["wrapper"]) => wrapper.get('[aria-label="Reload the preview"]').attributes("aria-busy") === "true"

describe("Console document preview renders", () => {
  it("drops a draft render whose token arrives after the switch to Published", async () => {
    const late = deferred<PreviewToken>()
    const { wrapper, state } = setup([late.promise])
    await flushPromises()
    await wrapper.findAll('[role="tab"]').find(tab => tab.text() === "Published")!.trigger("click")
    expect(state.view).toBe("published")
    await flushPromises()
    const [published] = frames(wrapper)
    expect(frames(wrapper)).toEqual([{ name: published!.name, src: "https://site.test/blog/hello?vitehub-content-published=", visible: false }])

    late.resolve(tokenOf("late"))
    await flushPromises()
    expect(submitted).toEqual([])
    expect(frames(wrapper)).toEqual([published])
    expect(loading(wrapper)).toBe(true)

    await load(wrapper, published!.name)
    expect(frames(wrapper)).toEqual([{ ...published, visible: true }])
    expect(loading(wrapper)).toBe(false)
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
  })

  it("posts only the newest render when tokens answer out of order, and ignores a stale failure", async () => {
    const first = deferred<PreviewToken>()
    const second = deferred<PreviewToken>()
    const { wrapper, state } = setup([first.promise, second.promise])
    await flushPromises()
    state.reloads++
    await flushPromises()

    second.resolve(tokenOf("second"))
    await flushPromises()
    first.reject(new Error("The old token request failed."))
    await flushPromises()

    const [frame] = frames(wrapper)
    expect(frames(wrapper)).toHaveLength(1)
    expect(submitted).toEqual([{ target: frame!.name, value: { token: "second", document: post("First") }, connected: true }])
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    await load(wrapper, frame!.name)
    expect(frames(wrapper)).toEqual([{ ...frame, visible: true }])
    expect(loading(wrapper)).toBe(false)
  })

  it("renders rapid field edits once, with the latest version", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    const { wrapper, state } = setup([Promise.resolve(tokenOf("token"))])
    await flushPromises()
    const [initial] = frames(wrapper)
    await load(wrapper, initial!.name)
    submitted.splice(0)

    for (const title of ["S", "Se", "Sec", "Second"]) {
      state.document = post(title)
      await flushPromises()
      vi.advanceTimersByTime(100)
    }
    vi.advanceTimersByTime(350)
    await flushPromises()
    expect(submitted.map(entry => entry.value)).toEqual([{ token: "token", document: post("Second") }])
    expect(frames(wrapper).map(frame => frame.visible)).toEqual([true, false])
    await load(wrapper, frames(wrapper)[1]!.name)
    expect(frames(wrapper)).toHaveLength(1)
    expect(frames(wrapper)[0]!.visible).toBe(true)
  })

  it("submits nothing after unmount, and a reopened preview renders on its own", async () => {
    const late = deferred<PreviewToken>()
    const first = setup([late.promise])
    await flushPromises()
    first.wrapper.unmount()
    late.resolve(tokenOf("late"))
    await flushPromises()
    expect(submitted).toEqual([])
    expect(document.querySelector("form")).toBeNull()

    vi.restoreAllMocks()
    const reopened = setup([Promise.resolve(tokenOf("reopened"))])
    await flushPromises()
    const [frame] = frames(reopened.wrapper)
    expect(submitted).toEqual([{ target: frame!.name, value: { token: "reopened", document: post("First") }, connected: true }])
    await load(reopened.wrapper, frame!.name)
    expect(loading(reopened.wrapper)).toBe(false)
    reopened.wrapper.unmount()
  })

  it("shows a failure with Retry when a frame of another origin does not load in 20 seconds", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    const { wrapper, preview } = setup([Promise.resolve(tokenOf("a")), Promise.resolve(tokenOf("a"))])
    await flushPromises()
    expect(submitted).toHaveLength(1)
    vi.advanceTimersByTime(19_999)
    expect(loading(wrapper)).toBe(true)
    vi.advanceTimersByTime(1)
    await flushPromises()
    expect(loading(wrapper)).toBe(false)
    expect(wrapper.get('[role="alert"]').text()).toContain("The page did not load in the preview.")

    await wrapper.get('[role="alert"] button').trigger("click")
    await flushPromises()
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    expect(submitted).toHaveLength(2)
    expect(preview).toHaveBeenCalledOnce()
    await load(wrapper, frames(wrapper).at(-1)!.name)
    vi.advanceTimersByTime(20_000)
    await flushPromises()
    expect(loading(wrapper)).toBe(false)
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
  })

  it("keeps waiting for a slow frame of the Console origin", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    const { wrapper } = setup([Promise.resolve(tokenOf("a"))], "draft", [], new URL("/blog/hello", Reflect.get(globalThis, "location").href).href)
    await flushPromises()
    vi.advanceTimersByTime(60_000)
    await flushPromises()
    expect(loading(wrapper)).toBe(true)
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
  })

  it("shows the error page of a draft render as a failure with Retry, never as the Draft page", async () => {
    const { wrapper, preview } = setup([Promise.resolve(tokenOf("one")), Promise.resolve(tokenOf("two"))])
    await flushPromises()
    const [frame] = frames(wrapper)
    expect(submitted).toHaveLength(1)
    const element = wrapper.get(`iframe[name="${frame!.name}"]`).element
    const page = new (Reflect.get(globalThis, "DOMParser") as new () => { parseFromString(html: string, type: string): unknown })()
      .parseFromString('<!doctype html><html><head><meta name="vitehub-content-preview-error" content="The page redirects to https://other.test, which is another site."></head><body></body></html>', "text/html")
    const origin: string = Reflect.get(Reflect.get(globalThis, "location"), "origin")
    Object.defineProperty(element, "contentWindow", { configurable: true, value: { location: { href: `${origin}/blog/hello`, origin } } })
    Object.defineProperty(page, "location", { configurable: true, value: { pathname: "/blog/hello", search: "" } })
    Object.defineProperty(element, "contentDocument", { configurable: true, value: page })
    element.dispatchEvent(new Event("load"))
    await flushPromises()
    const alert = wrapper.get('[role="alert"]')
    expect(alert.text()).toContain("The page redirects to https://other.test, which is another site.")
    expect(wrapper.findAll("iframe")).toHaveLength(0)
    expect(loading(wrapper)).toBe(false)

    await alert.get("button").trigger("click")
    await flushPromises()
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    expect(submitted).toHaveLength(2)
    expect(preview).toHaveBeenCalledTimes(1)
  })

  it("edits the raw field value and restores its formatted text on Escape", async () => {
    const { wrapper } = setup([Promise.resolve(tokenOf("one"))], "draft", ["title"])
    await flushPromises()
    const host = wrapper.findComponent(ConsoleDocumentPreview)
    const [frame] = frames(wrapper)
    const element = wrapper.get(`iframe[name="${frame!.name}"]`).element
    const page = new (Reflect.get(globalThis, "DOMParser") as new () => { parseFromString(html: string, type: string): unknown })()
      .parseFromString('<!doctype html><html><head></head><body><h1 data-content-field="posts:hello#title">Title: First</h1></body></html>', "text/html") as { querySelector(selector: string): { textContent: string, click(): void, dispatchEvent(event: unknown): boolean } | null, defaultView: unknown }
    const origin: string = Reflect.get(Reflect.get(globalThis, "location"), "origin")
    Object.defineProperty(page, "location", { configurable: true, value: { pathname: "/blog/hello", search: "" } })
    Object.defineProperty(element, "contentWindow", { configurable: true, value: { location: { href: `${origin}/blog/hello`, origin } } })
    Object.defineProperty(element, "contentDocument", { configurable: true, value: page })
    element.dispatchEvent(new Event("load"))
    await flushPromises()
    const heading = page.querySelector("h1")!
    heading.click()
    heading.textContent += "!"
    heading.dispatchEvent(new Event("input", { bubbles: true }))
    await flushPromises()
    expect(host.emitted("edit")?.at(-1)).toEqual(["title", "First!"])
    const KeyboardEvent = Reflect.get(globalThis, "KeyboardEvent") as new (type: string, init: object) => unknown
    heading.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
    await flushPromises()
    expect(host.emitted("edit")?.at(-1)).toEqual(["title", "First"])
    expect(heading.textContent).toBe("Title: First")
  })
})

interface PageElement { textContent: string | null, click(): void, dispatchEvent(event: unknown): boolean, scrollIntoView(options?: object): void }
interface PageDocument { querySelector(selector: string): PageElement | null, querySelectorAll(selector: string): ArrayLike<PageElement>, defaultView: unknown }

async function openPage(wrapper: ReturnType<typeof setup>["wrapper"], html: string): Promise<PageDocument> {
  const element = wrapper.get("iframe").element
  const page = new (Reflect.get(globalThis, "DOMParser") as new () => { parseFromString(html: string, type: string): unknown })()
    .parseFromString(`<!doctype html><html><head></head><body>${html}</body></html>`, "text/html") as PageDocument
  const origin: string = Reflect.get(Reflect.get(globalThis, "location"), "origin")
  Object.defineProperty(page, "location", { configurable: true, value: { pathname: "/blog/hello", search: "" } })
  Object.defineProperty(element, "contentWindow", { configurable: true, value: { location: { href: `${origin}/blog/hello`, origin } } })
  Object.defineProperty(element, "contentDocument", { configurable: true, value: page })
  element.dispatchEvent(new Event("load"))
  await flushPromises()
  return page
}

describe("Console document preview links body blocks", () => {
  const html = '<p data-source-path="0">Intro</p><ul data-source-path="1"><li data-source-path="1.0">One</li></ul><p data-content-field="posts:hello#title">Title</p>'
  const rects = () => vi.spyOn(Reflect.get(globalThis, "Element").prototype, "getClientRects").mockReturnValue([{}] as never)

  it("shows the block of a source path, and falls back to its text on a page without marks", async () => {
    rects()
    const { wrapper, state } = setup([Promise.resolve(tokenOf("one"))])
    await flushPromises()
    const page = await openPage(wrapper, html)
    const item = page.querySelector("li")!
    const scroll = vi.spyOn(item, "scrollIntoView").mockImplementation(() => {})
    state.block = { path: "1.0", text: ["One"] }
    await flushPromises()
    expect(scroll).toHaveBeenCalledWith({ block: "center" })

    const unmarked = setup([Promise.resolve(tokenOf("two"))])
    await flushPromises()
    const plain = await openPage(unmarked.wrapper, '<p data-content-field="posts:hello#title">Title</p>')
    const title = plain.querySelector("p")!
    const fallback = vi.spyOn(title, "scrollIntoView").mockImplementation(() => {})
    unmarked.state.block = { path: "4", text: ["Title"] }
    await flushPromises()
    expect(fallback).toHaveBeenCalledWith({ block: "center" })
  })

  it("skips repeated field text and tries the next line", async () => {
    rects()
    const { wrapper, state } = setup([Promise.resolve(tokenOf("one"))])
    await flushPromises()
    const page = await openPage(wrapper, '<p data-content-field="posts:hello#a">Continue</p><p data-content-field="posts:hello#b"> CONTINUE </p><p data-content-field="posts:hello#title">Title</p>')
    const scrolls = Array.from(page.querySelectorAll("p"), item => vi.spyOn(item, "scrollIntoView").mockImplementation(() => {}))
    state.block = { text: ["Continue"] }
    await flushPromises()
    for (const scroll of scrolls) expect(scroll).not.toHaveBeenCalled()
    state.block = { text: ["Continue", "Title"] }
    await flushPromises()
    expect(scrolls[2]).toHaveBeenCalledWith({ block: "center" })
  })

  it("tells the editor which block the pointer is over, and which block a click lands on", async () => {
    const { wrapper } = setup([Promise.resolve(tokenOf("one"))])
    await flushPromises()
    const page = await openPage(wrapper, html)
    const host = wrapper.findComponent(ConsoleDocumentPreview)
    const PointerEvent = Reflect.get(globalThis, "MouseEvent") as new (type: string, init: object) => unknown
    const item = page.querySelector("li")!
    item.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }))
    expect(host.emitted("hoverBlock")?.at(-1)).toEqual(["1.0"])
    item.dispatchEvent(new PointerEvent("pointerout", { bubbles: true }))
    expect(host.emitted("hoverBlock")?.at(-1)).toEqual([])
    item.click()
    expect(host.emitted("focusBlock")).toEqual([["1.0"]])
    page.querySelector("[data-content-field]")!.click()
    expect(host.emitted("focusBlock")).toHaveLength(1)
    expect(host.emitted("select")).toEqual([["title"]])
  })
})


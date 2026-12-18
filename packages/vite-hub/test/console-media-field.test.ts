// @vitest-environment happy-dom
import type { Element, HTMLButtonElement, Window } from "happy-dom"
import { createApp, defineComponent, h, nextTick, ref } from "vue"
import { afterEach, expect, it, vi } from "vitest"

import { provideConsoleMediaPicker } from "../src/console/runtime/client/media"
import ConsoleMediaField from "../src/console/runtime/components/console-media-field.vue"

import type { ConsoleMediaPicker } from "../src/console/runtime/client/media"

let cleanup: (() => void) | undefined
afterEach(() => { cleanup?.() })

function mountField(kind: "file" | "image", pick: ConsoleMediaPicker["pick"], options: { accept?: string[], value?: unknown } = {}) {
  const model = ref(options.value)
  const { document } = globalThis as unknown as Pick<Window, "document">
  const host = document.createElement("div")
  document.body.append(host)
  const app = createApp(defineComponent({
    setup() {
      provideConsoleMediaPicker({ pick })
      return () => h(ConsoleMediaField, { accept: options.accept, inputId: "cover", kind, label: "Cover", modelValue: model.value, "onUpdate:modelValue": (value: unknown) => { model.value = value } })
    },
  }))
  app.mount(host as never)
  cleanup = () => { app.unmount(); host.remove() }
  return { host, model }
}

function transfer(files: File[], types: string[] = ["Files"]) {
  return { files, types }
}

function fire(target: Element | null, type: string, init: Record<string, unknown>) {
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.assign(event, init)
  ;(target as unknown as EventTarget).dispatchEvent(event)
  return event
}

const png = () => new File(["x"], "cover.png", { type: "image/png" })
const stored = { reference: { contentType: "image/png", pathname: "images/cover.png", size: 1 }, src: "images/cover.png" }

it("uploads a dropped image and sets the reference", async () => {
  const pick = vi.fn<ConsoleMediaPicker["pick"]>(async () => [stored])
  const { host, model } = mountField("image", pick)
  const target = host.firstElementChild!
  const over = fire(target, "dragover", { dataTransfer: transfer([png()]) })
  expect(over.defaultPrevented).toBe(true)
  await Promise.resolve()
  expect(target.hasAttribute("data-dragging")).toBe(true)
  fire(target, "drop", { dataTransfer: transfer([png()]) })
  await vi.waitFor(() => expect(model.value).toEqual({ contentType: "image/png", pathname: "images/cover.png", size: 1 }))
  expect(pick.mock.calls[0]![0]).toMatchObject({ files: [expect.objectContaining({ name: "cover.png" })], kind: "image", multiple: false })
})

it("routes a paste targeted outside the field to the focused media button", async () => {
  const pick = vi.fn<ConsoleMediaPicker["pick"]>(async () => [stored])
  const { host, model } = mountField("image", pick)
  const outside = host.ownerDocument.createElement("textarea")
  host.append(outside)
  await nextTick()
  const clipboardData = transfer([png()])
  outside.focus()
  expect(fire(outside, "paste", { clipboardData }).defaultPrevented).toBe(false)
  expect(pick).not.toHaveBeenCalled()
  host.querySelector<HTMLButtonElement>("#cover")!.focus()
  expect(fire(outside, "paste", { clipboardData: transfer([], ["text/plain"]) }).defaultPrevented).toBe(false)
  expect(fire(outside, "paste", { clipboardData }).defaultPrevented).toBe(true)
  await vi.waitFor(() => expect(model.value).toMatchObject({ pathname: "images/cover.png" }))
})

it("keeps the field empty when a replacement finishes after removal", async () => {
  let resolveReplacement: (value: Awaited<ReturnType<ConsoleMediaPicker["pick"]>>) => void = () => {}
  const replacement = new Promise<Awaited<ReturnType<ConsoleMediaPicker["pick"]>>>((resolve) => { resolveReplacement = resolve })
  const pick = vi.fn<ConsoleMediaPicker["pick"]>(() => replacement)
  const { host, model } = mountField("image", pick, { value: { pathname: "images/previous.png" } })
  fire(host.firstElementChild, "drop", { dataTransfer: transfer([png()]) })
  await vi.waitFor(() => expect(host.querySelector("[role=progressbar]")).not.toBeNull())
  fire(host.querySelector('[aria-label="Remove cover"]'), "click", {})
  expect(model.value).toBeUndefined()
  resolveReplacement([stored])
  await vi.waitFor(() => expect(host.querySelector("[role=progressbar]")).toBeNull())
  expect(model.value).toBeUndefined()
})

it("refuses a file that is not an image with a sentence", async () => {
  const pick = vi.fn<ConsoleMediaPicker["pick"]>(async () => [stored])
  const { host, model } = mountField("image", pick)
  fire(host.firstElementChild, "drop", { dataTransfer: transfer([new File(["x"], "notes.pdf", { type: "application/pdf" })]) })
  await vi.waitFor(() => expect(host.textContent).toContain("notes.pdf is not an image."))
  expect(pick).not.toHaveBeenCalled()
  expect(model.value).toBeUndefined()
})

it("accepts any file on a file field", async () => {
  const pick = vi.fn<ConsoleMediaPicker["pick"]>(async () => [{ reference: { pathname: "docs/notes.pdf" }, src: "docs/notes.pdf" }])
  const { host, model } = mountField("file", pick)
  fire(host.firstElementChild, "drop", { dataTransfer: transfer([new File(["x"], "notes.pdf", { type: "application/pdf" })]) })
  await vi.waitFor(() => expect(model.value).toEqual({ pathname: "docs/notes.pdf" }))
})

it("lists configured types when it refuses an image", async () => {
  const pick = vi.fn<ConsoleMediaPicker["pick"]>(async () => [stored])
  const { host } = mountField("image", pick, { accept: ["image/png"] })
  fire(host.firstElementChild, "drop", { dataTransfer: transfer([new File(["x"], "cover.jpg", { type: "image/jpeg" })]) })
  await vi.waitFor(() => expect(host.querySelector('[role="status"]')?.textContent).toBe("cover.jpg is not a file type this field accepts. Choose a file of type image/png."))
  expect(pick).not.toHaveBeenCalled()
})

it("shows the upload progress while the picker uploads", async () => {
  let report: ((value: number) => void) | undefined
  let finish: (() => void) | undefined
  const pick = vi.fn<ConsoleMediaPicker["pick"]>(request => new Promise((resolve) => {
    report = request.onProgress
    finish = () => resolve([stored])
  }))
  const { host } = mountField("image", pick)
  fire(host.firstElementChild, "drop", { dataTransfer: transfer([png()]) })
  await vi.waitFor(() => expect(report).toBeDefined())
  report!(0.5)
  await vi.waitFor(() => expect(host.querySelector("[role=progressbar]")?.getAttribute("aria-valuenow")).toBe("50"))
  expect(host.textContent).toContain("Uploading cover.png 50%")
  finish!()
  await vi.waitFor(() => expect(host.querySelector("[role=progressbar]")).toBeNull())
})

it("keeps image fields as strings and previews a picked Blob on the project origin", async () => {
  const { describeConsoleSchemaFields } = await import("../src/console/runtime/client/schema-form")
  const { default: ConsoleSchemaField } = await import("../src/console/runtime/components/console-schema-field.vue")
  const [field] = describeConsoleSchemaFields({
    type: "object",
    properties: { cover: { type: "object", properties: { src: { type: "string" }, alt: { type: "string" } } } },
  })
  const { document } = globalThis as unknown as Pick<Window, "document">
  const host = document.createElement("div")
  const model = ref<unknown>({ src: "/old.png", alt: "Old" })
  const app = createApp(defineComponent({
    setup() {
      provideConsoleMediaPicker({
        pick: async () => [{ ...stored, alt: "New" }],
        resolveSrc: src => src.startsWith("/") ? undefined : `https://example.test/uploads/${src}`,
      })
      return () => h(ConsoleSchemaField, { field: field!, errors: {}, modelValue: model.value, "onUpdate:modelValue": (value: unknown) => { model.value = value } })
    },
  }))
  app.mount(host as never)
  cleanup = () => app.unmount()
  host.querySelector("button")!.click()
  await nextTick()
  const choose = [...host.querySelectorAll("button")].find(button => button.textContent.includes("Choose image"))
  choose!.click()
  await vi.waitFor(() => expect(model.value).toEqual({ src: stored.src, alt: "New" }))
  expect(host.querySelector("img")?.src).toBe("https://example.test/uploads/images/cover.png")
})

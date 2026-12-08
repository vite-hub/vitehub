// @vitest-environment happy-dom
import type { Element, Window } from "happy-dom"
import { createApp, defineComponent, h, ref } from "vue"
import { afterEach, expect, it, vi } from "vitest"

import { provideConsoleMediaPicker } from "../src/console/runtime/client/media"
import ConsoleMediaField from "../src/console/runtime/components/console-media-field.vue"

import type { ConsoleMediaPicker } from "../src/console/runtime/client/media"

let cleanup: (() => void) | undefined
afterEach(() => { cleanup?.() })

function mountField(kind: "file" | "image", pick: ConsoleMediaPicker["pick"]) {
  const model = ref<unknown>()
  const { document } = globalThis as unknown as Pick<Window, "document">
  const host = document.createElement("div")
  document.body.append(host)
  const app = createApp(defineComponent({
    setup() {
      provideConsoleMediaPicker({ pick })
      return () => h(ConsoleMediaField, { inputId: "cover", kind, label: "Cover", modelValue: model.value, "onUpdate:modelValue": (value: unknown) => { model.value = value } })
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

it("uploads a pasted image", async () => {
  const pick = vi.fn<ConsoleMediaPicker["pick"]>(async () => [stored])
  const { host, model } = mountField("image", pick)
  fire(host.firstElementChild, "paste", { clipboardData: transfer([png()]) })
  await vi.waitFor(() => expect(model.value).toMatchObject({ pathname: "images/cover.png" }))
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

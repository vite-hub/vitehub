// @vitest-environment happy-dom
import { enableAutoUnmount, flushPromises, mount } from "@vue/test-utils"
import { createMemoryHistory, createRouter } from "vue-router"
import { afterEach, expect, it, vi } from "vitest"

import BlobPage from "../src/console/runtime/components/console-blob.vue"
import MediaLibrary from "../src/console/runtime/components/console-media-library.vue"
import { createConsoleMediaClient } from "../src/console/runtime/client/media-library"
import * as requests from "../src/console/runtime/client/request"

enableAutoUnmount(afterEach)
afterEach(() => { vi.restoreAllMocks() })

function gate() {
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  return { pending, release }
}

function page(pathname: string, etag: string) {
  return {
    items: [{ contentType: "image/png", etag, metadata: { alt: "Selected" }, pathname, size: 10, uploadedAt: "2026-01-01T00:00:00Z" }],
    cursor: null, folders: [], store: "default", stores: ["default"],
  }
}

async function mountLibrary(kind: "blob" | "content", file: string, sectionsBase = "/sections") {
  const component = kind === "blob" ? BlobPage : MediaLibrary
  const path = `/${kind}`
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path, component }] })
  await router.push({ path, query: { file } })
  const props = kind === "blob"
    ? { agentsBase: "/agents", blobBase: "/blob", definitionsBase: "/definitions", kvBase: "/kv", searchBase: "/search", sectionsBase }
    : { client: createConsoleMediaClient("/media", "content"), label: "Media", section: "content" }
  const wrapper = mount(component, {
    props,
    global: {
      plugins: [router],
      stubs: { ConsoleSearch: true, ConsolePageHeader: true, ConsoleMediaBrowser: true, Icon: true, CopyButton: true, ConsoleMenu: true },
    },
  })
  return { router, wrapper }
}

it("reloads selected metadata into the replacement client when read-only access resolves", async () => {
  const access = gate()
  const file = "images/selected.png"
  const list = vi.fn().mockResolvedValueOnce(page(file, "first-etag")).mockResolvedValueOnce(page(file, "second-etag"))
  vi.spyOn(requests, "requestConsole").mockImplementation(async base => {
    if (base === "/read-only/sections") {
      await access.pending
      return { readOnly: ["blob"] }
    }
    return list()
  })
  const { wrapper } = await mountLibrary("blob", file, "/read-only/sections")
  await vi.waitFor(() => expect(wrapper.get("aside").text()).toContain("first-etag"))
  access.release()
  await vi.waitFor(() => expect(wrapper.get("aside").text()).toContain("second-etag"))
  expect(wrapper.get("aside").text()).toContain("image/png")
  expect(wrapper.get("aside").text()).toContain("Selected")
  expect(list).toHaveBeenCalledTimes(2)
})

for (const kind of ["blob", "content"] as const) {
  it.each(["success", "failure"])(`keeps the selected ${kind} file after a late %s for the previous file`, async outcome => {
    const first = gate()
    const requested: string[] = []
    vi.spyOn(requests, "requestConsole").mockImplementation(async (base, options) => {
      if (base === "/sections") return { readOnly: [] }
      if (options?.query?.action === "usage") return { references: {} }
      const body = options?.body
      const pathname = body && typeof body === "object" && "pathname" in body ? body.pathname : options?.query?.prefix
      if (typeof pathname !== "string") throw new Error("Missing pathname")
      requested.push(pathname)
      if (pathname === "old.png") {
        await first.pending
        if (outcome === "failure") throw new Error("Missing old.png")
      }
      if (base === "/blob") return page(pathname, "etag")
      return { name: pathname, pathname, contentType: "image/png", size: 10, createdAt: "2026-01-01T00:00:00Z" }
    })
    const { router, wrapper } = await mountLibrary(kind, "old.png")
    await router.push({ query: { file: "current.png" } })
    await vi.waitFor(() => expect(wrapper.get("aside h2").text()).toBe("current.png"))
    expect(requested).toEqual(["old.png", "current.png"])
    first.release()
    await flushPromises()
    expect(wrapper.get("aside h2").text()).toBe("current.png")
  })

  it(`dismisses the ${kind} error when closing a missing file`, async () => {
    vi.spyOn(requests, "requestConsole").mockImplementation(async base => {
      if (base === "/sections") return { readOnly: [] }
      throw new Error("File missing")
    })
    const { wrapper, router } = await mountLibrary(kind, "missing.png")
    await vi.waitFor(() => expect(wrapper.text()).toContain("File missing"))
    await wrapper.get('[data-slot="empty"] button').trigger("click")
    await vi.waitFor(() => expect(router.currentRoute.value.query.file).toBeUndefined())
    expect(wrapper.text()).not.toContain("File missing")
  })
}

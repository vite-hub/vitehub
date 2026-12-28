// @vitest-environment happy-dom
import { flushPromises, mount, shallowMount } from "@vue/test-utils"
import { defineComponent, h, ref } from "vue"
import { afterEach, describe, expect, it, vi } from "vitest"

import { createConsoleDocumentsClient, stableConsoleJSON } from "../src/console/runtime/client/documents"
import { consoleExportItem } from "../src/console/runtime/client/download"
import { readConsoleLocalDraft, writeConsoleLocalDraft } from "../src/console/runtime/client/preview"
import { setConsoleProject } from "../src/console/runtime/client/project"
import { ConsoleRequestError } from "../src/console/runtime/client/request"
import { useConsoleToast } from "../src/console/runtime/client/toast"
import ConsoleDocumentEditor from "../src/console/runtime/components/console-document-editor.vue"
import ConsoleSeoPanel from "../src/console/runtime/components/console-seo-panel.vue"
import ConsoleDocumentDiff from "../src/console/runtime/components/console-document-diff.vue"

import type { ConsoleDocument, ConsoleDocumentCollection } from "../src/console/runtime/client/documents"
import { ButtonStub } from "./console-button"
import { documentStubs } from "./console-document-stubs"

const claimLease = vi.hoisted(() => vi.fn(async () => true))
const beforeRouteLeave = vi.hoisted(() => vi.fn<(guard: () => Promise<false | undefined>) => void>())
const beforeRouteUpdate = vi.hoisted(() => vi.fn<(guard: (to: { path: string, query: Record<string, unknown> }, from: { path: string, query: Record<string, unknown> }) => Promise<false | undefined> | undefined) => void>())
const window: EventTarget & { readonly parent: unknown } = Reflect.get(globalThis, "window")

vi.mock("vue-router", () => ({
  onBeforeRouteLeave: beforeRouteLeave,
  onBeforeRouteUpdate: beforeRouteUpdate,
  useRoute: () => ({ query: {} }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}))
vi.mock("../src/console/runtime/components/console-markdown-editor.vue", () => ({
  default: { name: "ConsoleMarkdownEditor", props: ["modelValue"], emits: ["update:modelValue"], setup: (_props: unknown, { expose }: { expose: (exposed: object) => void }) => {
    expose({ commit: async () => undefined })
    return () => null
  } },
}))
vi.mock("../src/console/runtime/client/presence", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/console/runtime/client/presence")>(),
  useConsoleDocumentPresence: () => ({
    acquire: claimLease,
    claim: claimLease,
    holder: ref(null),
    input: vi.fn(),
    mayWrite: ref(true),
    mode: ref("free"),
    others: ref([]),
    ownOtherTab: ref(false),
    presence: ref(null),
    refresh: vi.fn(async () => undefined),
    resume: vi.fn(),
    unreachable: ref(false),
  }),
}))

const collection: ConsoleDocumentCollection = {
  access: { read: true, write: true, publish: true },
  format: "json",
  label: "Posts",
  name: "posts",
  path: "posts/*.json",
  schema: { type: "object", properties: { title: { type: "string" } } },
  titleField: "title",
}
const draft: ConsoleDocument = {
  body: "",
  collection: "posts",
  conflict: { published: "site-before-read" },
  data: { title: "My draft" },
  digest: "draft-digest",
  id: "hello",
  path: "posts/hello.json",
  revision: "draft-revision",
  state: "changed",
  updatedAt: null,
}
const site: ConsoleDocument = { ...draft, conflict: undefined, data: { title: "Site version" }, digest: "site-digest", state: "published" }
const saved: ConsoleDocument = { ...draft, conflict: undefined, digest: "saved-digest" }

const ConsoleDialog = defineComponent({
  props: { open: Boolean },
  setup: (props, { slots }) => () => props.open ? h("section", [slots.body?.(), slots.footer?.()]) : null,
})

const wrappers: Array<{ unmount(): void }> = []
afterEach(() => {
  for (const wrapper of wrappers.splice(0)) wrapper.unmount()
  sessionStorage.clear()
  setConsoleProject({ origin: "", base: "" })
  claimLease.mockClear()
  beforeRouteLeave.mockClear()
  beforeRouteUpdate.mockClear()
})

const stubs = {
  ...documentStubs,
  ConsoleAlert: { props: ["title", "description"], template: "<div>{{ title }}<slot name='description'>{{ description }}</slot><slot name='actions' /></div>" },
  Status: { props: ["label"], template: "<span><slot>{{ label }}</slot></span>" },
  StatusIndicator: { template: "<span />" },
  StatusLabel: { template: "<span><slot /></span>" },
  Button: ButtonStub,
  ConsoleDialog,
  ConsoleMenu: true,
}

async function mountEditor(published: () => Promise<ConsoleDocument | null>, initial = draft) {
  const client = {
    ...createConsoleDocumentsClient("", "content"),
    get: vi.fn(async (_collection: string, _id: string, ref?: "draft" | "published") => ref === "published" ? await published() : initial),
    save: vi.fn(async () => saved),
  }
  const wrapper = shallowMount(ConsoleDocumentEditor, {
    props: { changes: 0, client, collection, documentId: "hello" },
    global: { stubs },
  })
  wrappers.push(wrapper)
  await flushPromises()
  await wrapper.get("header button").trigger("click")
  await flushPromises()
  return { wrapper, client }
}

describe("Document publishing", () => {
  it("lets a writer save a draft without publishing permission", async () => {
    const client = { ...createConsoleDocumentsClient("", "content"), get: vi.fn(async () => site) }
    const writer = { ...collection, access: { ...collection.access, publish: false } }
    const wrapper = shallowMount(ConsoleDocumentEditor, {
      props: { changes: 0, client, collection: writer, documentId: "hello" },
      global: { stubs },
    })
    wrappers.push(wrapper)
    await flushPromises()
    await wrapper.get("#field-title").setValue("A revised title")
    expect(wrapper.get('[data-label="Save draft"]').attributes("disabled")).toBeUndefined()
    expect(wrapper.find('[data-label="Publish"]').exists()).toBe(false)
    expect(wrapper.find('[aria-label="More publish options"]').exists()).toBe(false)
  })

  it("keeps Publish visible and disabled on an unchanged page", async () => {
    const client = { ...createConsoleDocumentsClient("", "content"), get: vi.fn(async () => site) }
    const wrapper = shallowMount(ConsoleDocumentEditor, {
      props: { changes: 0, client, collection, documentId: "hello" },
      global: { stubs: { ...stubs, ConsoleMenu: { inheritAttrs: false, template: "<slot />" } } },
    })
    wrappers.push(wrapper)
    await flushPromises()

    expect(wrapper.get('[data-label="Publish"]').attributes("disabled")).toBeDefined()
    expect(wrapper.get('[aria-label="More publish options"]').attributes("disabled")).toBeDefined()
    await wrapper.get("#field-title").setValue("A revised title")
    expect(wrapper.get('[data-label="Publish"]').attributes("disabled")).toBeUndefined()
    expect(wrapper.get('[aria-label="More publish options"]').attributes("disabled")).toBeUndefined()
  })
})

describe("Document SEO", () => {
  it.each(["markdown", "yaml", "json"] as const)("edits %s page SEO in the main tabs and shares overrides and defaults with social previews", async (format) => {
    setConsoleProject({ origin: "", base: "/p/1", app: { origin: "https://site.test", base: "" }, remote: true })
    const properties = { title: { type: "string" }, seo: { type: "object", "x-vitehub-seo": {} } }
    const path = format === "markdown" ? "index.md" : `index.${format}`
    const page: ConsoleDocumentCollection = { ...collection, format, path, kind: "singleton", document: "index", url: "/", schema: { type: "object", properties } }
    const client = { ...createConsoleDocumentsClient("", "content"), get: vi.fn(async () => ({ ...site, path, id: "index" })) }
    const wrapper = shallowMount(ConsoleDocumentEditor, {
      props: { changes: 0, client, collection: page, documentId: "index" },
      global: { stubs: { ...stubs, ConsoleSeoPanel: false } },
    })
    wrappers.push(wrapper)
    await flushPromises()
    const tabs = wrapper.getComponent({ name: "ConsoleTabs" })
    expect(tabs.props("items")).toEqual([{ value: "content", label: "Content" }, { value: "seo", label: "SEO" }])
    expect(wrapper.find('[aria-label="Page SEO"]').exists()).toBe(false)
    const preview = wrapper.getComponent({ name: "ConsoleSocialPreview" })
    expect(preview.props("title")).toBe("Site version")
    tabs.vm.$emit("update:modelValue", "seo")
    await flushPromises()
    const panel = wrapper.get('[aria-label="Page SEO"]').getComponent(ConsoleSeoPanel)
    expect(panel.props()).toMatchObject({ embedded: true })
    panel.vm.$emit("update:modelValue", { title: "Search title", canonical: "https://example.com/post", image: "/og.png" })
    await flushPromises()
    expect(preview.props()).toMatchObject({ title: "Search title", path: "https://example.com/post", host: "site.test", image: "https://site.test/og.png" })
    expect(panel.props()).toMatchObject({ fallbacks: { title: "Site version" } })
    const root = document.createElement("main")
    root.className = "vitehub-console"
    root.innerHTML = wrapper.html()
    document.body.append(root)
    const save = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:console")
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {})
    try {
      expect(root.innerHTML).toContain("Search title")
      await consoleExportItem.onSelect()
      const file = save.mock.calls[0]?.[0]
      if (!(file instanceof Blob)) throw new Error("Missing HTML download")
      const html = await file.text()
      expect(html).toContain('data-slot="workbench"')
      expect(html).not.toContain("Search title")
      expect(html).not.toContain("https://example.com/post")
    } finally {
      click.mockRestore()
      save.mockRestore()
      root.remove()
    }
    panel.vm.$emit("update:modelValue", undefined)
    await flushPromises()
    expect(preview.props("title")).toBe("Site version")
  })
})

describe("Remote draft preview", () => {
  it("keeps the editor open when the preview button opens a new tab", async () => {
    setConsoleProject({ origin: "https://site.test", base: "" })
    const client = {
      ...createConsoleDocumentsClient("", "content"),
      get: vi.fn(async () => ({ ...draft, url: "/blog/hello", conflict: undefined })),
      openPreview: vi.fn(async () => undefined),
    }
    const wrapper = shallowMount(ConsoleDocumentEditor, { props: { changes: 0, client, collection, documentId: "hello" }, global: { stubs } })
    wrappers.push(wrapper)
    await flushPromises()

    await wrapper.get('[aria-label="Open the preview in a new tab"]').trigger("click")

    expect(client.openPreview).toHaveBeenCalledExactlyOnceWith("posts", "hello")
    expect(wrapper.find('[data-slot="workbench"]').exists()).toBe(true)
  })
})

describe("New document file path", () => {
  const hint = (wrapper: { get(selector: string): { text(): string } }) => wrapper.get("#field-id-hint").text()

  async function mountCreating() {
    const wrapper = shallowMount(ConsoleDocumentEditor, {
      props: { changes: 0, client: createConsoleDocumentsClient("", "content"), collection },
      global: { stubs: { ...stubs, ConsoleSchemaForm: { template: "<div><slot /></div>" }, ConsolePropertyRow: { template: "<div><slot /></div>" }, ConsoleInput: { props: ["modelValue"], emits: ["update:modelValue"], template: "<div><input :value='modelValue' @input=\"$emit('update:modelValue', $event.target.value)\" /><slot name='trailing' /></div>" } } },
    })
    wrappers.push(wrapper)
    await flushPromises()
    return wrapper
  }

  it("shows the folder and a placeholder id before a title", async () => {
    const wrapper = await mountCreating()

    expect(hint(wrapper)).toBe("posts/hello-world.json")
    expect(wrapper.get("#field-id").attributes("aria-describedby")).toBe("field-id-hint")
    expect(wrapper.get("#field-id").element.nextElementSibling?.id).toBe("field-id-hint")
  })

  it("follows the title until the id is edited", async () => {
    const wrapper = await mountCreating()

    await wrapper.get("textarea").setValue("My first post")
    expect(hint(wrapper)).toBe("posts/my-first-post.json")
    expect(wrapper.get(".mobile-header").attributes("data-export-omit")).toBeDefined()
    expect(wrapper.get("#field-id-hint").attributes("data-export-omit")).toBeDefined()

    await wrapper.get("#field-id input").setValue("custom")
    expect(hint(wrapper)).toBe("posts/custom.json")
  })
})

describe("Embedded editor exit guards", () => {
  it.each(["shared", "local", "deleted"] as const)("reports pending %s edits to the page tools and clears the guard on unmount", async (mode) => {
    const postMessage = vi.fn()
    const parent = vi.spyOn(window, "parent", "get").mockReturnValue({ postMessage })
    const origin: string = Reflect.get(Reflect.get(globalThis, "location"), "origin")
    try {
      const shared = { ...draft, conflict: undefined }
      if (mode !== "shared") {
        const start = { body: shared.body!, data: shared.data }
        writeConsoleLocalDraft(sessionStorage, "posts", "hello", {
          base: shared.digest, start, version: mode === "local" ? { ...start, data: { title: "Private edits" } } : start,
        })
      }
      const client = {
        ...createConsoleDocumentsClient("", "content"),
        get: vi.fn(async () => mode === "deleted" ? null : shared),
        list: vi.fn(async () => ({ items: [], nextCursor: null, total: 0 })),
      }
      const wrapper = shallowMount(ConsoleDocumentEditor, { props: { changes: 0, client, collection, documentId: "hello" }, global: { stubs } })
      wrappers.push(wrapper)
      await flushPromises()
      if (mode === "shared") {
        expect(postMessage).toHaveBeenLastCalledWith({ type: "vitehub:dirty", dirty: false }, origin)
        await wrapper.get("textarea").setValue("Pending shared edits")
        await flushPromises()
      }
      expect(postMessage).toHaveBeenLastCalledWith({ type: "vitehub:dirty", dirty: true }, origin)
      wrapper.unmount()
      expect(postMessage).toHaveBeenLastCalledWith({ type: "vitehub:dirty", dirty: false }, origin)
    } finally {
      parent.mockRestore()
    }
  })
})

describe("Published conflict comparison", () => {
  it.each(["The site is temporarily unavailable.", "The published document has invalid fields."])("blocks resolution and preserves the error: %s", async (message) => {
    const published = vi.fn<() => Promise<ConsoleDocument | null>>()
      .mockRejectedValueOnce(new Error(message))
      .mockResolvedValueOnce(site)
    const { wrapper, client } = await mountEditor(published)

    expect(wrapper.get('[role="alert"]').text()).toContain(message)
    expect(wrapper.text()).not.toContain("The site no longer has")
    expect(wrapper.findComponent(ConsoleDocumentDiff).exists()).toBe(false)
    expect(wrapper.find('[data-label="Use the site version"]').exists()).toBe(false)
    const keep = wrapper.get('[data-label="Keep my draft"]')
    expect(keep.attributes("disabled")).toBeDefined()
    await keep.trigger("click")
    expect(client.save).not.toHaveBeenCalled()

    await wrapper.get('[data-label="Retry"]').trigger("click")
    await flushPromises()
    expect(published).toHaveBeenCalledTimes(2)
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    expect(wrapper.getComponent(ConsoleDocumentDiff).props()).toMatchObject({ before: { body: site.body, data: site.data } })
    await wrapper.get('[data-label="Keep my draft"]').trigger("click")
    await flushPromises()
    expect(client.save).toHaveBeenCalledWith("posts", "hello", expect.objectContaining({ data: draft.data, ifPublishedDigest: site.digest }))
  })

  it("blocks resolution while the site read is pending", async () => {
    let resolve!: (value: ConsoleDocument) => void
    const published = new Promise<ConsoleDocument>(done => { resolve = done })
    const { wrapper, client } = await mountEditor(() => published)
    expect(wrapper.get('[data-label="Keep my draft"]').attributes("disabled")).toBeDefined()
    expect(wrapper.findComponent(ConsoleDocumentDiff).exists()).toBe(false)
    expect(client.save).not.toHaveBeenCalled()
    resolve(site)
    await flushPromises()
    expect(wrapper.get('[data-label="Keep my draft"]').attributes("disabled")).toBeUndefined()
    await wrapper.get('[data-label="Use the site version"]').trigger("click")
    await flushPromises()
    expect(client.save).toHaveBeenCalledWith("posts", "hello", expect.objectContaining({ data: site.data, ifPublishedDigest: site.digest }))
  })

  it("discards an earlier comparison when reopening fails to read the site", async () => {
    const published = vi.fn<() => Promise<ConsoleDocument | null>>()
      .mockResolvedValueOnce(site)
      .mockRejectedValueOnce(new Error("The site is unavailable."))
    const { wrapper, client } = await mountEditor(published)
    expect(wrapper.find('[data-label="Use the site version"]').exists()).toBe(true)
    await wrapper.get('[data-label="Keep editing"]').trigger("click")
    await wrapper.get("header button").trigger("click")
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain("The site is unavailable.")
    expect(wrapper.findComponent(ConsoleDocumentDiff).exists()).toBe(false)
    expect(wrapper.find('[data-label="Use the site version"]').exists()).toBe(false)
    expect(wrapper.get('[data-label="Keep my draft"]').attributes("disabled")).toBeDefined()
    expect(client.save).not.toHaveBeenCalled()
  })

  it.each(["site-before-read", null])("confirms deletion with a successful null read (known digest: %s)", async (knownDigest) => {
    const published = vi.fn(async () => null)
    const { wrapper, client } = await mountEditor(published, { ...draft, conflict: { published: knownDigest } })
    expect(published).toHaveBeenCalledOnce()
    expect(wrapper.text()).toContain("The site no longer has")
    expect(wrapper.getComponent(ConsoleDocumentDiff).props()).toMatchObject({ before: null })
    await wrapper.get('[data-label="Keep my draft"]').trigger("click")
    await flushPromises()
    expect(client.save).toHaveBeenCalledWith("posts", "hello", expect.objectContaining({ data: draft.data, ifPublishedDigest: null }))
  })
})

const conflictError = (ref?: "published") => new ConsoleRequestError(409, "Conflict", { code: "WORKSPACE_CONFLICT", details: ref ? { ref, documents: [] } : {} })

function conflictStore() {
  let version = 0
  const store = {
    site: { ...site, data: { title: "Site from Git" }, digest: "site-2" } as ConsoleDocument,
    shared: { ...draft, data: { title: "Shared, saved by someone else" }, digest: "shared-2", conflict: { published: "site-1" } } as ConsoleDocument,
    move(data: Record<string, unknown>) {
      store.shared = { ...store.shared, data, digest: `shared-moved-${++version}` }
    },
  }
  const client = {
    ...createConsoleDocumentsClient("", "content"),
    get: vi.fn(async (_collection: string, _id: string, ref?: "draft" | "published") => structuredClone(ref === "published" ? store.site : store.shared)),
    save: vi.fn(async (_collection: string, _id: string, input: { data?: Record<string, unknown>, ifDigest?: string | null, ifPublishedDigest?: string | null, live?: boolean }) => {
      if (input.ifDigest !== store.shared.digest) throw conflictError()
      if (input.ifPublishedDigest !== undefined && input.ifPublishedDigest !== store.site.digest) throw conflictError()
      store.shared = { ...store.shared, conflict: input.ifPublishedDigest === undefined ? store.shared.conflict : undefined, data: input.data ?? {}, digest: `shared-saved-${++version}` }
      return structuredClone(store.shared)
    }),
    publish: vi.fn(async (_collection: string, documents: Array<{ digest: string | null, id: string }>) => {
      if (documents[0]?.digest !== store.shared.digest) throw conflictError()
      if (store.shared.conflict) throw conflictError("published")
      store.site = { ...store.shared, conflict: undefined, state: "published" }
      return { documents: [{ id: "hello" }] }
    }),
  }
  return { store, client }
}

const privateEdit = { title: "PRIVATE local edit" }

async function reviewSharedPublish() {
  const { store, client } = conflictStore()
  writeConsoleLocalDraft(sessionStorage, "posts", "hello", { base: "shared-1", start: { body: "", data: { title: "Shared start" } }, version: { body: "", data: privateEdit } })
  const wrapper = shallowMount(ConsoleDocumentEditor, { props: { changes: 0, client, collection, documentId: "hello" }, global: { stubs } })
  wrappers.push(wrapper)
  await flushPromises()
  await wrapper.get('header [data-label="Publish shared draft"]').trigger("click")
  await flushPromises()
  expect(wrapper.getComponent(ConsoleDocumentDiff).props()).toMatchObject({ after: { body: "", data: store.shared.data } })
  await wrapper.get('section [data-label="Publish shared draft"]').trigger("click")
  await flushPromises()
  expect(client.publish).not.toHaveBeenCalled()
  return { store, client, wrapper }
}

function savedPrivateData(client: ReturnType<typeof conflictStore>["client"]): boolean {
  return client.save.mock.calls.some(([, , input]) => input.data?.title === privateEdit.title)
}

describe("Publish shared draft from Local only, when the site changed too", () => {
  it("compares the reviewed shared draft, never the private edits", async () => {
    const { store, wrapper, client } = await reviewSharedPublish()
    expect(wrapper.getComponent(ConsoleDocumentDiff).props()).toEqual(expect.objectContaining({ before: { body: "", data: store.site.data }, after: { body: "", data: store.shared.data } }))
    expect(wrapper.text()).toContain("Your local edits are not part of it")
    expect(wrapper.find('[data-label="Keep my draft"]').exists()).toBe(false)
    expect(wrapper.find('[data-label="Keep the shared draft"]').exists()).toBe(true)
    expect(client.save).not.toHaveBeenCalled()
  })

  it("keeps the shared draft with the lease and both digests, then publishes it, and the private edits stay in the tab", async () => {
    const { store, wrapper, client } = await reviewSharedPublish()
    const reviewed = store.shared
    await wrapper.get('[data-label="Keep the shared draft"]').trigger("click")
    await flushPromises()
    expect(claimLease).toHaveBeenCalled()
    expect(client.save).toHaveBeenCalledOnce()
    const [, , input] = client.save.mock.calls[0]!
    expect(input).toMatchObject({ data: reviewed.data, ifDigest: reviewed.digest, ifPublishedDigest: "site-2" })
    expect(input).not.toHaveProperty("live")
    expect(wrapper.getComponent(ConsoleDocumentDiff).props()).toMatchObject({ after: { body: "", data: reviewed.data } })
    await wrapper.get('section [data-label="Publish shared draft"]').trigger("click")
    await flushPromises()
    expect(client.publish).toHaveBeenLastCalledWith("posts", [{ digest: store.shared.digest, id: "hello" }])
    expect(store.site.data).toEqual(reviewed.data)
    expect(savedPrivateData(client)).toBe(false)
    expect(readConsoleLocalDraft(sessionStorage, "posts", "hello")?.version.data).toEqual(privateEdit)
    expect(wrapper.find('header [data-label="Publish shared draft"]').exists()).toBe(true)
  })

  it("uses the site version for the shared draft only", async () => {
    const { store, wrapper, client } = await reviewSharedPublish()
    await wrapper.get('[data-label="Use the site version"]').trigger("click")
    await flushPromises()
    expect(client.save).toHaveBeenCalledOnce()
    expect(client.save.mock.calls[0]![2]).toMatchObject({ data: { title: "Site from Git" }, ifDigest: "shared-2", ifPublishedDigest: "site-2" })
    expect(store.shared.data).toEqual({ title: "Site from Git" })
    expect(savedPrivateData(client)).toBe(false)
    expect(readConsoleLocalDraft(sessionStorage, "posts", "hello")?.version.data).toEqual(privateEdit)
  })

  it("saves nothing when the person keeps editing", async () => {
    const { wrapper, client } = await reviewSharedPublish()
    await wrapper.get('[data-label="Keep editing"]').trigger("click")
    await flushPromises()
    expect(client.save).not.toHaveBeenCalled()
    expect(readConsoleLocalDraft(sessionStorage, "posts", "hello")?.version.data).toEqual(privateEdit)
  })

  it.each([
    ["a newer shared save", (store: ReturnType<typeof conflictStore>["store"]) => store.move({ title: "Shared, saved again" })],
    ["another site change", (store: ReturnType<typeof conflictStore>["store"]) => { store.site = { ...store.site, digest: "site-3" } }],
  ])("overwrites nothing after %s while comparing, and reviews again", async (_name, race) => {
    const { store, wrapper, client } = await reviewSharedPublish()
    race(store)
    const before = structuredClone(store.shared)
    await wrapper.get('[data-label="Keep the shared draft"]').trigger("click")
    await flushPromises()
    expect(client.save.mock.settledResults[0]?.type).toBe("rejected")
    expect(store.shared).toEqual(before)
    expect(wrapper.find('[data-label="Keep the shared draft"]').exists()).toBe(false)
    expect(wrapper.getComponent(ConsoleDocumentDiff).props()).toMatchObject({ after: { body: "", data: store.shared.data } })
    expect(savedPrivateData(client)).toBe(false)
  })

  it("saves the private edits only through Apply, after its own comparison with the newer shared draft", async () => {
    const { store, wrapper, client } = await reviewSharedPublish()
    await wrapper.get('[data-label="Keep the shared draft"]').trigger("click")
    await flushPromises()
    await wrapper.get('[data-label="Cancel"]').trigger("click")
    await wrapper.get('[data-label="Apply to shared draft"]').trigger("click")
    await flushPromises()
    expect(client.save.mock.settledResults.at(-1)?.type).toBe("rejected")
    expect(store.shared.data.title).not.toBe(privateEdit.title)
    const compared = store.shared.digest
    await wrapper.get('[data-label="Overwrite with mine"]').trigger("click")
    await flushPromises()
    expect(client.save).toHaveBeenLastCalledWith("posts", "hello", expect.objectContaining({ data: privateEdit, ifDigest: compared }))
    expect(store.shared.data).toEqual(privateEdit)
    expect(readConsoleLocalDraft(sessionStorage, "posts", "hello")).toBeUndefined()
  })
})

const valueOf = (element: unknown): unknown => Reflect.get(Object(element), "value")

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((done, fail) => {
    resolve = done
    reject = fail
  })
  return { promise, resolve, reject }
}

describe("Apply local edits while the person keeps typing", () => {
  const markdown: ConsoleDocumentCollection = { ...collection, format: "markdown", path: "posts/*.md" }
  const shared: ConsoleDocument = { ...draft, conflict: undefined, body: "Shared body", data: { title: "Shared" }, digest: "shared-1", path: "posts/hello.md" }
  const applied = { body: "Applied body", data: { title: "Applied title" } }
  const typed = { body: "Typed during apply", data: { title: "Typed title" } }

  async function openLocal() {
    writeConsoleLocalDraft(sessionStorage, "posts", "hello", { base: "shared-1", start: { body: shared.body, data: shared.data }, version: applied })
    const request = deferred<ConsoleDocument>()
    const client = {
      ...createConsoleDocumentsClient("", "content"),
      get: vi.fn(async (): Promise<ConsoleDocument | null> => structuredClone(shared)),
      save: vi.fn((_collection: string, _id: string, _input: { body?: string, data?: Record<string, unknown>, ifDigest?: string | null }) => request.promise),
    }
    const mount = () => {
      const wrapper = shallowMount(ConsoleDocumentEditor, { props: { changes: 0, client, collection: markdown, documentId: "hello" }, global: { stubs: { ...stubs, ConsoleMarkdownEditor: false } } })
      wrappers.push(wrapper)
      return wrapper
    }
    const wrapper = mount()
    await flushPromises()
    await wrapper.get('article [data-label="Apply to shared draft"]').trigger("click")
    await flushPromises()
    expect(client.save).toHaveBeenCalledOnce()
    await wrapper.get("textarea").setValue(typed.data.title)
    wrapper.getComponent({ name: "ConsoleMarkdownEditor" }).vm.$emit("update:modelValue", typed.body)
    await flushPromises()
    return { client, request, wrapper, mount }
  }

  function sentEdits(client: Awaited<ReturnType<typeof openLocal>>["client"]) {
    return client.save.mock.calls.map(([, , input]) => ({ body: input.body, data: input.data }))
  }

  it("saves only the version it sent, and keeps later edits local, stored, and unsaved", async () => {
    const { client, request, wrapper, mount } = await openLocal()
    request.resolve({ ...shared, ...structuredClone(applied), digest: "shared-2" })
    await flushPromises()

    expect(sentEdits(client)).toEqual([applied])
    expect(valueOf(wrapper.get("textarea").element)).toBe(typed.data.title)
    expect(wrapper.getComponent({ name: "ConsoleMarkdownEditor" }).props("modelValue")).toBe(typed.body)
    expect(wrapper.text()).toContain("Local edits · not saved")
    expect(readConsoleLocalDraft(sessionStorage, "posts", "hello")).toEqual({ base: "shared-2", start: applied, version: typed })

    wrapper.unmount()
    const reloaded = mount()
    await flushPromises()
    expect(valueOf(reloaded.get("textarea").element)).toBe(typed.data.title)
    expect(reloaded.text()).toContain("Local edits · not saved")

    client.save.mockResolvedValueOnce({ ...shared, ...structuredClone(typed), digest: "shared-3" })
    await reloaded.get('article [data-label="Apply to shared draft"]').trigger("click")
    await flushPromises()
    expect(client.save).toHaveBeenLastCalledWith("posts", "hello", expect.objectContaining({ ...typed, ifDigest: "shared-2" }))
    expect(readConsoleLocalDraft(sessionStorage, "posts", "hello")).toBeUndefined()
  })

  it("grows the title with its text through CSS, not a script that sets its height", async () => {
    const { wrapper } = await openLocal()
    const title = wrapper.get("textarea")
    expect(title.classes()).toContain("field-sizing-content")
    expect(title.element.style.height).toBe("")
  })

  it("keeps every edit local after a failed save", async () => {
    const { client, request, wrapper } = await openLocal()
    request.reject(new ConsoleRequestError(500, "Server Error", { code: "INTERNAL" }))
    await flushPromises()
    expect(sentEdits(client)).toEqual([applied])
    expect(valueOf(wrapper.get("textarea").element)).toBe(typed.data.title)
    expect(readConsoleLocalDraft(sessionStorage, "posts", "hello")).toEqual({ base: "shared-1", start: { body: shared.body, data: shared.data }, version: typed })
    expect(wrapper.text()).toContain("Local edits · not saved")
  })

  it("keeps every edit local after a conflict, and overwrites only with the latest edits on request", async () => {
    const { client, request, wrapper } = await openLocal()
    const theirs = { ...shared, data: { title: "Someone else" }, digest: "shared-other" }
    client.get.mockResolvedValue(structuredClone(theirs))
    request.reject(conflictError())
    await flushPromises()
    expect(readConsoleLocalDraft(sessionStorage, "posts", "hello")?.version).toEqual(typed)
    expect(wrapper.getComponent(ConsoleDocumentDiff).props()).toMatchObject({ after: typed })
    client.save.mockResolvedValueOnce({ ...theirs, ...structuredClone(typed), digest: "shared-3" })
    await wrapper.get('[data-label="Overwrite with mine"]').trigger("click")
    await flushPromises()
    expect(client.save).toHaveBeenLastCalledWith("posts", "hello", expect.objectContaining({ ...typed, ifDigest: "shared-other" }))
    expect(readConsoleLocalDraft(sessionStorage, "posts", "hello")).toBeUndefined()
  })

  for (const [name, failure] of [
    ["offline", new TypeError("Failed to fetch")],
    ["a server error", new ConsoleRequestError(503, "The store is down.", { code: "UNAVAILABLE" })],
  ] as const) {
    it(`never offers to create the shared draft again when the read after a refused Apply fails ${name}`, async () => {
      const { client, request, wrapper } = await openLocal()
      const stored = readConsoleLocalDraft(sessionStorage, "posts", "hello")
      client.get.mockRejectedValueOnce(failure)
      request.reject(conflictError())
      await flushPromises()

      expect(wrapper.find(`section[title="Couldn't read the shared draft"]`).exists()).toBe(true)
      expect(wrapper.get('section [role="alert"]').text()).toBeTruthy()
      expect(wrapper.find('section[title="The shared draft was deleted"]').exists()).toBe(false)
      expect(wrapper.find('[data-label="Create again from mine"]').exists()).toBe(false)
      expect(wrapper.find('[data-label="Overwrite with mine"]').exists()).toBe(false)
      expect(wrapper.findComponent(ConsoleDocumentDiff).exists()).toBe(false)
      expect(readConsoleLocalDraft(sessionStorage, "posts", "hello")).toEqual({ ...stored, version: typed })
      expect(client.save).toHaveBeenCalledOnce()

      const theirs = { ...shared, data: { title: "Someone else" }, digest: "shared-other" }
      client.get.mockResolvedValueOnce(structuredClone(theirs))
      await wrapper.get('section [data-label="Retry"]').trigger("click")
      await flushPromises()
      expect(wrapper.find(`section[title="The shared draft changed"]`).exists()).toBe(true)
      expect(wrapper.getComponent(ConsoleDocumentDiff).props()).toMatchObject({ before: { body: theirs.body, data: theirs.data }, after: typed })
      client.save.mockResolvedValueOnce({ ...theirs, ...structuredClone(typed), digest: "shared-3" })
      await wrapper.get('section [data-label="Overwrite with mine"]').trigger("click")
      await flushPromises()
      expect(client.save).toHaveBeenLastCalledWith("posts", "hello", expect.objectContaining({ ...typed, ifDigest: "shared-other" }))
    })
  }

  it("offers Create again only when Retry confirms that the shared draft is gone", async () => {
    const { client, request, wrapper } = await openLocal()
    client.get.mockRejectedValueOnce(new TypeError("Failed to fetch")).mockRejectedValueOnce(new TypeError("Failed to fetch"))
    request.reject(conflictError())
    await flushPromises()
    await wrapper.get('section [data-label="Retry"]').trigger("click")
    await flushPromises()
    expect(wrapper.find(`section[title="Couldn't read the shared draft"]`).exists()).toBe(true)
    expect(wrapper.find('[data-label="Create again from mine"]').exists()).toBe(false)

    client.get.mockResolvedValueOnce(null)
    await wrapper.get('section [data-label="Retry"]').trigger("click")
    await flushPromises()
    expect(wrapper.find(`section[title="The shared draft was deleted"]`).exists()).toBe(true)
    expect(wrapper.getComponent(ConsoleDocumentDiff).props()).toMatchObject({ before: null, after: typed })
    client.save.mockResolvedValueOnce({ ...shared, ...structuredClone(typed), digest: "recreated" })
    await wrapper.get('section [data-label="Create again from mine"]').trigger("click")
    await flushPromises()
    expect(client.save).toHaveBeenLastCalledWith("posts", "hello", expect.objectContaining({ ...typed, ifDigest: null }))
    expect(readConsoleLocalDraft(sessionStorage, "posts", "hello")).toBeUndefined()
  })

  it("leaves Local only when nothing changed during the save", async () => {
    writeConsoleLocalDraft(sessionStorage, "posts", "hello", { base: "shared-1", start: { body: shared.body, data: shared.data }, version: applied })
    const client = {
      ...createConsoleDocumentsClient("", "content"),
      get: vi.fn(async () => structuredClone(shared)),
      save: vi.fn(async () => ({ ...shared, ...structuredClone(applied), digest: "shared-2" })),
    }
    const wrapper = shallowMount(ConsoleDocumentEditor, { props: { changes: 0, client, collection: markdown, documentId: "hello" }, global: { stubs: { ...stubs, ConsoleMarkdownEditor: false } } })
    wrappers.push(wrapper)
    await flushPromises()
    await wrapper.get('article [data-label="Apply to shared draft"]').trigger("click")
    await flushPromises()
    expect(readConsoleLocalDraft(sessionStorage, "posts", "hello")).toBeUndefined()
    expect(wrapper.text()).not.toContain("Local edits · not saved")
    expect(valueOf(wrapper.get("textarea").element)).toBe(applied.data.title)
  })
})

describe("Leaving Local only with pending body edits", () => {
  it.each(["Collaborative", "route leave", "collection", "document", "unload"])("confirms before losing an unchanged deleted draft through %s", async (destination) => {
    const shared: ConsoleDocument = { ...draft, body: "Shared body", conflict: undefined }
    const start = { body: shared.body!, data: shared.data }
    writeConsoleLocalDraft(sessionStorage, "posts", "hello", { base: shared.digest, start, version: start })
    const client = {
      ...createConsoleDocumentsClient("", "content"),
      get: vi.fn<() => Promise<ConsoleDocument | null>>(async () => structuredClone(shared)),
      list: vi.fn(async () => ({ items: [], nextCursor: null, total: 0 })),
      save: vi.fn(),
    }
    const menu = defineComponent({ name: "ConsoleMenu", props: ["items"], setup: () => () => null })
    const changes = ref(0)
    const Host = defineComponent(() => () => h(ConsoleDocumentEditor, { changes: changes.value, client, collection: { ...collection, format: "markdown", path: "posts/*.md" }, documentId: "hello" }))
    const wrapper = shallowMount(Host, { global: { stubs: { ...stubs, ConsoleDocumentEditor: false, ConsoleMarkdownEditor: false, ConsoleMenu: menu } } })
    wrappers.push(wrapper)
    await flushPromises()
    client.get.mockResolvedValue(null)
    changes.value = 1
    await flushPromises()
    expect(wrapper.text()).toContain("The shared draft was deleted after your local edits started")
    expect(wrapper.text()).not.toContain("Local edits · not saved")

    if (destination === "Collaborative") {
      const items = wrapper.findAllComponents(menu).flatMap(item => item.props("items").flat()) as Array<{ label: string, onUpdateChecked?: () => void }>
      items.find(item => item.label === "Collaborative")!.onUpdateChecked!()
      await flushPromises()
    }
    else if (destination === "unload") {
      const close = new Event("beforeunload", { cancelable: true })
      expect(window.dispatchEvent(close)).toBe(false)
    }
    else if (destination === "route leave") {
      expect(await beforeRouteLeave.mock.calls.at(-1)![0]()).toBe(false)
    }
    else {
      expect(await beforeRouteUpdate.mock.calls.at(-1)![0]({ path: destination === "collection" ? "/content/posts" : "/content/posts/other", query: {} }, { path: "/content/posts/hello", query: {} })).toBe(false)
    }
    expect(readConsoleLocalDraft(sessionStorage, "posts", "hello")?.version).toEqual(start)
    expect(client.save).not.toHaveBeenCalled()
    if (destination !== "unload") {
      expect(wrapper.find('[data-label="Discard local edits"]').exists()).toBe(true)
      await wrapper.get('[data-label="Keep editing locally"]').trigger("click")
      expect(readConsoleLocalDraft(sessionStorage, "posts", "hello")?.version).toEqual(start)
      await wrapper.get('[data-label="Discard…"]').trigger("click")
      await wrapper.get('[data-label="Discard local edits"]').trigger("click")
      await flushPromises()
      expect(readConsoleLocalDraft(sessionStorage, "posts", "hello")).toBeUndefined()
    }
  })

  it.each([false, true])("waits for the body commit before deciding whether to discard (body changed: %s)", async (changed) => {
    const shared: ConsoleDocument = { ...draft, body: "Shared body", conflict: undefined }
    const start = { body: shared.body!, data: shared.data }
    writeConsoleLocalDraft(sessionStorage, "posts", "hello", { base: shared.digest, start, version: start })
    const client = { ...createConsoleDocumentsClient("", "content"), get: vi.fn(async () => structuredClone(shared)), save: vi.fn() }
    const menu = defineComponent({ name: "ConsoleMenu", props: ["items"], setup: () => () => null })
    const wrapper = shallowMount(ConsoleDocumentEditor, {
      props: { changes: 0, client, collection: { ...collection, format: "markdown", path: "posts/*.md" }, documentId: "hello" },
      global: { stubs: { ...stubs, ConsoleMarkdownEditor: false, ConsoleMenu: menu } },
    })
    wrappers.push(wrapper)
    await flushPromises()
    const body = wrapper.getComponent({ name: "ConsoleMarkdownEditor" })
    const pending = deferred<void>()
    const commit = vi.spyOn(body.vm.$.exposed!, "commit").mockImplementation(async () => {
      await pending.promise
      if (changed) body.vm.$emit("update:modelValue", "Pending local body")
    })
    const items = wrapper.findAllComponents(menu).flatMap(item => item.props("items").flat()) as Array<{ label: string, onUpdateChecked?: () => void }>
    items.find(item => item.label === "Collaborative")!.onUpdateChecked!()
    await flushPromises()
    expect(commit).toHaveBeenCalledOnce()
    expect(readConsoleLocalDraft(sessionStorage, "posts", "hello")).toBeDefined()
    expect(body.vm.$.isUnmounted).toBe(false)

    pending.resolve()
    await flushPromises()
    expect(client.save).not.toHaveBeenCalled()
    if (changed) {
      expect(wrapper.find('[data-label="Discard local edits"]').exists()).toBe(true)
      expect(readConsoleLocalDraft(sessionStorage, "posts", "hello")?.version.body).toBe("Pending local body")
      expect(body.props("modelValue")).toBe("Pending local body")
    }
    else {
      expect(readConsoleLocalDraft(sessionStorage, "posts", "hello")).toBeUndefined()
      expect(wrapper.text()).not.toContain("Local edits · not saved")
    }
  })
})

describe("Shared changes while Local only", () => {
  it("keeps pending local body edits mounted when a dismissed publish succeeds", async () => {
    const shared: ConsoleDocument = { ...draft, body: "Shared body", conflict: undefined }
    const start = { body: shared.body!, data: shared.data }
    writeConsoleLocalDraft(sessionStorage, "posts", "hello", { base: shared.digest, start, version: start })
    const pending = deferred<{ documents: Array<{ id: string }> }>()
    const client = {
      ...createConsoleDocumentsClient("", "content"),
      get: vi.fn(async () => structuredClone(shared)),
      publish: vi.fn(() => pending.promise),
    }
    const wrapper = shallowMount(ConsoleDocumentEditor, {
      props: { changes: 0, client, collection: { ...collection, format: "markdown", path: "posts/*.md" }, documentId: "hello" },
      global: { stubs: { ...stubs, ConsoleMarkdownEditor: false } },
    })
    wrappers.push(wrapper)
    await flushPromises()
    await wrapper.get('header [data-label="Publish shared draft"]').trigger("click")
    await flushPromises()
    await wrapper.get('section [data-label="Publish shared draft"]').trigger("click")
    await wrapper.get('section [data-label="Cancel"]').trigger("click")
    const body = wrapper.getComponent({ name: "ConsoleMarkdownEditor" })

    pending.resolve({ documents: [{ id: "hello" }] })
    await flushPromises()
    expect(body.vm.$.isUnmounted).toBe(false)
    body.vm.$emit("update:modelValue", "Pending local body")
    await flushPromises()
    expect(body.props("modelValue")).toBe("Pending local body")
    expect(readConsoleLocalDraft(sessionStorage, "posts", "hello")).toMatchObject({ base: shared.digest, version: { body: "Pending local body" } })
    expect(client.publish).toHaveBeenCalledWith("posts", [{ digest: shared.digest, id: "hello" }])
  })

  it.each([
    [false, "leave"], [true, "leave"],
    [false, "/content/posts"], [true, "/content/posts"],
    [false, "/content/posts/other"], [true, "/content/posts/other"],
  ] as const)("guards navigation after committing the local body (changed: %s, to: %s)", async (changed, destination) => {
    const shared: ConsoleDocument = { ...draft, body: "Shared body", conflict: undefined }
    const start = { body: shared.body!, data: shared.data }
    writeConsoleLocalDraft(sessionStorage, "posts", "hello", { base: shared.digest, start, version: start })
    const client = { ...createConsoleDocumentsClient("", "content"), get: vi.fn(async () => structuredClone(shared)) }
    const wrapper = shallowMount(ConsoleDocumentEditor, {
      props: { changes: 0, client, collection: { ...collection, format: "markdown", path: "posts/*.md" }, documentId: "hello" },
      global: { stubs: { ...stubs, ConsoleMarkdownEditor: false } },
    })
    wrappers.push(wrapper)
    await flushPromises()
    const body = wrapper.getComponent({ name: "ConsoleMarkdownEditor" })
    const pending = deferred<void>()
    const commit = vi.spyOn(body.vm.$.exposed!, "commit").mockImplementation(async () => {
      await pending.promise
      if (changed) body.vm.$emit("update:modelValue", "Pending local body")
    })
    const current = { path: "/content/posts/hello", query: {} }
    await beforeRouteUpdate.mock.calls.at(-1)![0](current, current)
    expect(commit).not.toHaveBeenCalled()
    const navigate = () => destination === "leave"
      ? beforeRouteLeave.mock.calls.at(-1)![0]()
      : beforeRouteUpdate.mock.calls.at(-1)![0]({ path: destination, query: {} }, current)
    const leave = navigate()
    pending.resolve()
    expect(await leave).toBe(changed ? false : undefined)
    await flushPromises()
    expect(wrapper.find('[data-label="Discard local edits"]').exists()).toBe(changed)
    if (changed) {
      expect(readConsoleLocalDraft(sessionStorage, "posts", "hello")?.version.body).toBe("Pending local body")
      expect(body.vm.$.isUnmounted).toBe(false)
      const close = new Event("beforeunload", { cancelable: true })
      window.dispatchEvent(close)
      expect(close.defaultPrevented).toBe(true)
      await wrapper.get('[data-label="Discard local edits"]').trigger("click")
      await flushPromises()
      expect(readConsoleLocalDraft(sessionStorage, "posts", "hello")).toBeUndefined()
      expect(await navigate()).toBeUndefined()
    }
  })

  it("reads the shared draft in place, without remounting the body editor, while the exit commit is pending", async () => {
    const shared: ConsoleDocument = { ...draft, body: "Shared body", conflict: undefined }
    const start = { body: shared.body!, data: shared.data }
    writeConsoleLocalDraft(sessionStorage, "posts", "hello", { base: shared.digest, start, version: start })
    const moved: ConsoleDocument = { ...shared, body: "Someone else's body", digest: "moved-digest" }
    const client = { ...createConsoleDocumentsClient("", "content"), get: vi.fn(async (): Promise<ConsoleDocument | null> => structuredClone(shared)), save: vi.fn() }
    const menu = defineComponent({ name: "ConsoleMenu", props: ["items"], setup: () => () => null })
    const changes = ref(0)
    const Host = defineComponent(() => () => h(ConsoleDocumentEditor, { changes: changes.value, client, collection: { ...collection, format: "markdown", path: "posts/*.md" }, documentId: "hello" }))
    const wrapper = shallowMount(Host, { global: { stubs: { ...stubs, ConsoleDocumentEditor: false, ConsoleMarkdownEditor: false, ConsoleMenu: menu } } })
    wrappers.push(wrapper)
    await flushPromises()
    const body = wrapper.getComponent({ name: "ConsoleMarkdownEditor" })
    const pending = deferred<void>()
    vi.spyOn(body.vm.$.exposed!, "commit").mockImplementation(async () => {
      await pending.promise
      if (!body.vm.$.isUnmounted) body.vm.$emit("update:modelValue", "Pending local body")
    })
    const items = wrapper.findAllComponents(menu).flatMap(item => item.props("items").flat()) as Array<{ label: string, onUpdateChecked?: () => void }>
    items.find(item => item.label === "Collaborative")!.onUpdateChecked!()
    await flushPromises()

    client.get.mockResolvedValue(structuredClone(moved))
    changes.value = 1
    await flushPromises()
    expect(body.vm.$.isUnmounted).toBe(false)
    expect(wrapper.findComponent({ name: "ConsoleMarkdownEditor" }).props("modelValue")).toBe("Shared body")

    pending.resolve()
    await flushPromises()
    expect(wrapper.find('[data-label="Discard local edits"]').exists()).toBe(true)
    expect(readConsoleLocalDraft(sessionStorage, "posts", "hello")).toMatchObject({ base: shared.digest, version: { body: "Pending local body" } })
    expect(client.save).not.toHaveBeenCalled()
  })
})

describe("Local only edits on the third review", () => {
  it("keeps the local edits of a singleton when its shared draft is gone", async () => {
    const settings: ConsoleDocumentCollection = { ...collection, kind: "singleton", label: "Settings", name: "settings", path: "settings.json" }
    writeConsoleLocalDraft(sessionStorage, "settings", "settings", { base: "shared-1", start: { body: "", data: { title: "Shared" } }, version: { body: "", data: privateEdit } })
    const client = {
      ...createConsoleDocumentsClient("", "content"),
      get: vi.fn(async () => null),
      list: vi.fn(async () => ({ items: [], nextCursor: null, total: 0 })),
      save: vi.fn(async () => saved),
    }
    const wrapper = shallowMount(ConsoleDocumentEditor, { props: { changes: 0, client, collection: settings, documentId: "settings" }, global: { stubs } })
    wrappers.push(wrapper)
    await flushPromises()
    expect(wrapper.getComponent({ name: "ConsoleSchemaForm" }).props("modelValue")).toEqual(privateEdit)
    expect(wrapper.text()).toContain("Local edits · not saved")
    expect(readConsoleLocalDraft(sessionStorage, "settings", "settings")?.version.data).toEqual(privateEdit)
    expect(client.save).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain("The shared draft was deleted after your local edits started")
    expect(wrapper.get('[data-label="Apply to shared draft"]').attributes("disabled")).toBeUndefined()
    const copy = wrapper.getComponent({ name: "CopyButton" })
    expect(copy.props()).toMatchObject({ label: "Copy" })
    expect(copy.attributes("aria-label")).toBe("Copy your local edits")
  })

  for (const [name, listed] of [["deleted from the draft", "deleted"], ["gone from the draft and the site", undefined]] as const) {
    it(`keeps local edits reachable, and creates nothing on its own, when the shared draft is ${name}`, async () => {
      writeConsoleLocalDraft(sessionStorage, "posts", "hello", { base: "shared-1", start: { body: "Shared body", data: { title: "Shared" } }, version: { body: "PRIVATE body", data: privateEdit } })
      const recreated: ConsoleDocument = { ...saved, body: "PRIVATE body", data: privateEdit, digest: "recreated" }
      const client = {
        ...createConsoleDocumentsClient("", "content"),
        get: vi.fn(async () => null),
        list: vi.fn(async () => ({ items: listed ? [{ ...draft, state: listed }] : [], nextCursor: null, total: listed ? 1 : 0 })),
        publish: vi.fn(),
        save: vi.fn(async (_collection: string, _id: string, input: { ifDigest?: string | null }) => {
          if (input.ifDigest !== null) throw new ConsoleRequestError(409, "Conflict", { code: "WORKSPACE_CONFLICT", details: {} })
          return recreated
        }),
      }
      const menu = defineComponent({ name: "ConsoleMenu", props: { items: { type: Array, default: () => [] } }, setup: (_props, { slots }) => () => h("div", slots.default?.()) })
      const posts: ConsoleDocumentCollection = { ...collection, format: "markdown", path: "posts/*.md" }
      const wrapper = shallowMount(ConsoleDocumentEditor, { props: { changes: 0, client, collection: posts, documentId: "hello" }, global: { stubs: { ...stubs, ConsoleMarkdownEditor: false, ConsoleMenu: menu } } })
      wrappers.push(wrapper)
      await flushPromises()

      expect(wrapper.find("[data-slot=empty]").exists()).toBe(false)
      expect(wrapper.get("#field-title").element).toHaveProperty("value", privateEdit.title)
      expect(wrapper.getComponent({ name: "ConsoleMarkdownEditor" }).props("modelValue")).toBe("PRIVATE body")
      expect(wrapper.text()).toContain("The shared draft was deleted after your local edits started")
      expect(wrapper.findAllComponents(menu).some(item => JSON.stringify(item.props("items")).includes("Local only"))).toBe(true)
      expect(wrapper.find('[aria-label="Editing: Local only"]').exists()).toBe(true)
      expect(wrapper.find('[data-label="Publish shared draft"]').exists()).toBe(false)
      expect(wrapper.find('[data-label="Publish deletion"]').exists()).toBe(false)
      expect(wrapper.get('[data-label="Discard…"]').attributes("disabled")).toBeUndefined()
      expect(readConsoleLocalDraft(sessionStorage, "posts", "hello")?.version).toEqual({ body: "PRIVATE body", data: privateEdit })

      await wrapper.get('[data-label="Apply to shared draft"]').trigger("click")
      await flushPromises()
      expect(client.save).toHaveBeenCalledOnce()
      expect(client.save.mock.calls[0]![2]).toMatchObject({ ifDigest: "shared-1" })
      expect(wrapper.text()).toContain("Local edits · not saved")
      await wrapper.get('section [data-label="Create again from mine"]').trigger("click")
      await flushPromises()
      expect(client.save).toHaveBeenCalledTimes(2)
      expect(client.save.mock.calls[1]![2]).toMatchObject({ body: "PRIVATE body", data: privateEdit, ifDigest: null })
      expect(readConsoleLocalDraft(sessionStorage, "posts", "hello")).toBeUndefined()
      expect(client.publish).not.toHaveBeenCalled()
    })
  }

  it("says a pull request opened, not published, when Publish shared draft opens one", async () => {
    writeConsoleLocalDraft(sessionStorage, "posts", "hello", { base: "shared-1", start: { body: "", data: { title: "Shared" } }, version: { body: "", data: privateEdit } })
    const shared: ConsoleDocument = { ...draft, conflict: undefined, data: { title: "Shared" }, digest: "shared-1" }
    const client = {
      ...createConsoleDocumentsClient("", "content"),
      get: vi.fn(async (_collection: string, _id: string, ref?: "draft" | "published") => structuredClone(ref === "published" ? site : shared)),
      publish: vi.fn(async () => ({ documents: [{ id: "hello" }], pending: true, pullRequest: { number: 12, url: "https://github.com/acme/site/pull/12" } })),
    }
    const wrapper = shallowMount(ConsoleDocumentEditor, { props: { changes: 0, client, collection, documentId: "hello" }, global: { stubs } })
    wrappers.push(wrapper)
    await flushPromises()
    await wrapper.get('header [data-label="Publish shared draft"]').trigger("click")
    await flushPromises()
    await wrapper.get('section [data-label="Publish shared draft"]').trigger("click")
    await flushPromises()
    expect(client.publish).toHaveBeenCalledWith("posts", [{ digest: "shared-1", id: "hello" }])
    const toast = useConsoleToast().toasts.value.at(-1)
    expect(toast?.title).toContain("Pull request #12 opened")
    expect(toast?.title).not.toContain("published")
    expect(toast?.action?.label).toBe("Open pull request")
    expect(readConsoleLocalDraft(sessionStorage, "posts", "hello")?.version.data).toEqual(privateEdit)
  })
})

describe.each(["subtitle", "constructor", "toString", "valueOf"])("Field errors on a field named %s", (name) => {
  it("keeps saved issues until the field changes and autosaves the first correction", async () => {
    const named: ConsoleDocumentCollection = { ...collection, schema: { type: "object", properties: { title: { type: "string" }, [name]: { type: "string" }, summary: { type: "string" } } } }
    const summaryIssue = { field: "summary", message: "Required", path: [] }
    const invalid: ConsoleDocument = { ...draft, conflict: undefined, data: { title: "My draft" }, issues: [{ field: name, message: "Required", path: [] }, summaryIssue] }
    const correctedData = { ...invalid.data, [name]: "value" }
    const client = {
      ...createConsoleDocumentsClient("", "content"),
      get: vi.fn(async () => invalid),
      save: vi.fn(async () => ({ ...saved, data: correctedData, issues: [summaryIssue] })),
    }
    const wrapper = mount(ConsoleDocumentEditor, {
      props: { changes: 0, client, collection: named, documentId: "hello" },
      global: { stubs: { ...stubs, ConsoleMarkdownEditor: true } },
    })
    wrappers.push(wrapper)
    await flushPromises()

    const input = () => wrapper.get(`#field-${name}`)
    expect(input().attributes("aria-invalid")).toBe("true")
    expect(wrapper.get("#field-summary").attributes("aria-invalid")).toBe("true")

    vi.useFakeTimers()
    try {
      await input().setValue("value")
      expect(input().attributes("aria-invalid")).toBeUndefined()
      expect(wrapper.get("#field-summary").attributes("aria-invalid")).toBe("true")

      await vi.advanceTimersByTimeAsync(1_000)
      expect(client.save).toHaveBeenCalledExactlyOnceWith("posts", "hello", expect.objectContaining({ data: correctedData }))
      expect(wrapper.get("#field-summary").attributes("aria-invalid")).toBe("true")
    }
    finally {
      vi.useRealTimers()
    }
  })
})

describe("Document editor dirty and localChanged parity across modes", () => {
  const markdownCollection: ConsoleDocumentCollection = {
    ...collection,
    format: "markdown",
    locales: ["en", "es"],
    path: "posts/*.md",
  }

  it("tracks dirty cleanly in creating, untranslated, base, and local modes as body and fields change and revert", async () => {
    const postMessage = vi.fn()
    const parent = vi.spyOn(window, "parent", "get").mockReturnValue({ postMessage })
    const origin: string = Reflect.get(Reflect.get(globalThis, "location"), "origin")
    const lastDirty = () => (postMessage.mock.calls.at(-1)?.[0] as { dirty?: boolean } | undefined)?.dirty
    try {
      const creatingClient = createConsoleDocumentsClient("", "content")
      const creatingWrapper = shallowMount(ConsoleDocumentEditor, {
        props: { changes: 0, client: creatingClient, collection: markdownCollection },
        global: { stubs: { ...stubs, ConsoleMarkdownEditor: false } },
      })
      wrappers.push(creatingWrapper)
      await flushPromises()
      expect(lastDirty()).toBe(false)
      const creatingBody = creatingWrapper.getComponent({ name: "ConsoleMarkdownEditor" })
      creatingBody.vm.$emit("update:modelValue", "New body")
      await flushPromises()
      expect(lastDirty()).toBe(true)
      creatingBody.vm.$emit("update:modelValue", "")
      await flushPromises()
      expect(lastDirty()).toBe(false)
      await creatingWrapper.get("textarea").setValue("Draft title")
      await flushPromises()
      expect(lastDirty()).toBe(true)
      creatingWrapper.unmount()

      const untranslatedDoc: ConsoleDocument = {
        ...draft,
        body: "English source body",
        conflict: undefined,
        data: { title: "English title" },
        fallback: true,
        locale: "en",
        path: "posts/hello.md",
        source: { digest: "src-1", path: "posts/hello.md" },
      }
      const untranslatedClient = {
        ...createConsoleDocumentsClient("", "content"),
        get: vi.fn(async () => structuredClone(untranslatedDoc)),
      }
      const untranslatedWrapper = shallowMount(ConsoleDocumentEditor, {
        props: { changes: 0, client: untranslatedClient, collection: markdownCollection, documentId: "hello", locale: "es" },
        global: { stubs: { ...stubs, ConsoleMarkdownEditor: false } },
      })
      wrappers.push(untranslatedWrapper)
      await flushPromises()
      expect(lastDirty()).toBe(false)
      const untranslatedBody = untranslatedWrapper.getComponent({ name: "ConsoleMarkdownEditor" })
      untranslatedBody.vm.$emit("update:modelValue", "Cuerpo traducido")
      await flushPromises()
      expect(lastDirty()).toBe(true)
      untranslatedBody.vm.$emit("update:modelValue", "English source body")
      await flushPromises()
      expect(lastDirty()).toBe(false)
      await untranslatedWrapper.get("textarea").setValue("Titulo traducido")
      await flushPromises()
      expect(lastDirty()).toBe(true)
      untranslatedWrapper.unmount()

      const baseDoc: ConsoleDocument = {
        ...site,
        body: "Saved body",
        data: { title: "Saved title" },
        path: "posts/hello.md",
      }
      const baseClient = {
        ...createConsoleDocumentsClient("", "content"),
        get: vi.fn(async () => structuredClone(baseDoc)),
      }
      const baseWrapper = shallowMount(ConsoleDocumentEditor, {
        props: { changes: 0, client: baseClient, collection: markdownCollection, documentId: "hello" },
        global: { stubs: { ...stubs, ConsoleMarkdownEditor: false } },
      })
      wrappers.push(baseWrapper)
      await flushPromises()
      expect(lastDirty()).toBe(false)
      const baseBody = baseWrapper.getComponent({ name: "ConsoleMarkdownEditor" })
      baseBody.vm.$emit("update:modelValue", "Edited body")
      await flushPromises()
      expect(lastDirty()).toBe(true)
      baseBody.vm.$emit("update:modelValue", "Saved body")
      await flushPromises()
      expect(lastDirty()).toBe(false)
      await baseWrapper.get("textarea").setValue("Edited title")
      await flushPromises()
      expect(lastDirty()).toBe(true)
      await baseWrapper.get("textarea").setValue("Saved title")
      await flushPromises()
      expect(lastDirty()).toBe(false)
      baseWrapper.unmount()

      const start = { body: "Local start body", data: { title: "Local start title" } }
      writeConsoleLocalDraft(sessionStorage, "posts", "hello", { base: baseDoc.digest, start, version: structuredClone(start) })
      const localWrapper = shallowMount(ConsoleDocumentEditor, {
        props: { changes: 0, client: baseClient, collection: markdownCollection, documentId: "hello" },
        global: { stubs: { ...stubs, ConsoleMarkdownEditor: false } },
      })
      wrappers.push(localWrapper)
      await flushPromises()
      expect(lastDirty()).toBe(false)
      expect(postMessage).toHaveBeenLastCalledWith({ type: "vitehub:dirty", dirty: false }, origin)
      const localBody = localWrapper.getComponent({ name: "ConsoleMarkdownEditor" })
      localBody.vm.$emit("update:modelValue", "Local edited body")
      await flushPromises()
      expect(lastDirty()).toBe(true)
      localBody.vm.$emit("update:modelValue", "Local start body")
      await flushPromises()
      expect(lastDirty()).toBe(false)
      await localWrapper.get("textarea").setValue("Local edited title")
      await flushPromises()
      expect(lastDirty()).toBe(true)
      await localWrapper.get("textarea").setValue("Local start title")
      await flushPromises()
      expect(lastDirty()).toBe(false)
    }
    finally {
      parent.mockRestore()
    }
  })

  it("serializes unsorted, already-sorted, null-prototype, and __proto__ objects deterministically", () => {
    const nullProto = Object.assign(Object.create(null) as Record<string, unknown>, { z: 1, a: 2 })
    const withProto = JSON.parse('{"z":1,"__proto__":{"b":2,"a":1},"a":0}')
    expect(stableConsoleJSON({ b: 1, a: [{ y: 2, x: 1 }, null] })).toBe('{"a":[{"x":1,"y":2},null],"b":1}')
    expect(stableConsoleJSON({ a: 1, b: 2 })).toBe('{"a":1,"b":2}')
    expect(stableConsoleJSON({ only: 1 })).toBe('{"only":1}')
    expect(stableConsoleJSON(nullProto)).toBe('{"a":2,"z":1}')
    expect(stableConsoleJSON(withProto)).toBe('{"__proto__":{"a":1,"b":2},"a":0,"z":1}')
  })
})

// @vitest-environment happy-dom
import { flushPromises, shallowMount } from "@vue/test-utils"
import { type DefineComponent, defineComponent, h, ref, shallowRef } from "vue"
import { afterEach, describe, expect, it, vi } from "vitest"

import { createConsoleDocumentsClient } from "../src/console/runtime/client/documents"
import { consoleLiveBodyMatches, useConsoleLiveDocument } from "../src/console/runtime/client/live"
import { setConsoleProject } from "../src/console/runtime/client/project"
import { readConsoleLocalDraft } from "../src/console/runtime/client/preview"
import { ConsoleRequestError } from "../src/console/runtime/client/request"
import ConsoleDocumentEditor from "../src/console/runtime/components/console-document-editor.vue"
import ConsoleDocumentDiff from "../src/console/runtime/components/console-document-diff.vue"

import type { ConsoleDocument, ConsoleDocumentCollection } from "../src/console/runtime/client/documents"
import { ButtonStub } from "./console-button"
import { documentStubs } from "./console-document-stubs"

const roomBody = vi.hoisted(() => ({ value: "" }))
const roomSave = vi.hoisted(() => vi.fn(async (): Promise<string | null> => "room-1"))
const roomOpen = vi.hoisted(() => vi.fn())
const roomReady = ref(true)
const roomReadOnly = ref<"access" | null>(null)
const room = vi.hoisted(() => ({ fields: undefined as { value: Record<string, unknown> | undefined } | undefined }))

const route = vi.hoisted(() => ({ current: { query: {} as Record<string, string | null> } }))
vi.mock("vue-router", async () => {
  const { reactive } = await import("vue")
  const current = (route.current = reactive({ query: {} }))
  return {
    onBeforeRouteLeave: vi.fn(),
    onBeforeRouteUpdate: vi.fn(),
    useRoute: () => current,
    useRouter: () => ({ push: vi.fn(), replace: vi.fn(({ query }: { query: Record<string, string | null> }) => (current.query = query)) }),
  }
})
vi.mock("../src/console/runtime/components/console-markdown-editor.vue", () => ({
  default: { name: "ConsoleMarkdownEditor", props: ["modelValue", "live"], emits: ["update:modelValue", "change"], setup: (_props: unknown, { expose }: { expose: (exposed: object) => void }) => {
    expose({ commit: async () => undefined, markdown: async () => roomBody.value })
    return () => null
  } },
}))
vi.mock("../src/console/runtime/client/live", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/console/runtime/client/live")>(),
  useConsoleLiveDocument: vi.fn((options: unknown) => (roomOpen(options), {
    document: shallowRef({}),
    fields: (room.fields = shallowRef<Record<string, unknown> | undefined>()),
    focus: () => undefined,
    issues: ref([]),
    readOnlyReason: roomReadOnly,
    saveStatus: ref({ savedAt: null }),
    writeFields: () => undefined,
    identity: shallowRef({ name: "Ana", color: "#000" }),
    others: ref([]),
    provider: shallowRef({}),
    ready: roomReady,
    save: roomSave,
    status: ref("connected"),
  })),
}))
vi.mock("../src/console/runtime/client/presence", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/console/runtime/client/presence")>(),
  useConsoleDocumentPresence: () => ({
    acquire: async () => true,
    claim: async () => true,
    holder: ref(null),
    mayWrite: ref(true),
    mode: ref("free"),
    others: ref([]),
    ownOtherTab: ref(false),
    presence: ref(null),
    resume: () => undefined,
    refresh: async () => undefined,
    unreachable: ref(false),
  }),
}))

const collection: ConsoleDocumentCollection = {
  access: { read: true, write: true, publish: true },
  format: "markdown",
  label: "Posts",
  name: "posts",
  path: "posts/*.md",
  schema: { type: "object", properties: { title: { type: "string" } } },
  titleField: "title",
}
const shared: ConsoleDocument = { body: "Saved by the room", collection: "posts", data: { title: "Shared" }, digest: "room-1", id: "hello", path: "posts/hello.md", revision: "r1", state: "changed", updatedAt: null }

const ConsoleMenu = defineComponent({
  name: "ConsoleMenu",
  props: { items: { type: Array, default: () => [] } },
  setup: (_props, { slots }) => () => h("div", slots.default?.()),
})
const stubs = {
  ...documentStubs,
  ConsoleAlert: { props: ["title", "description"], template: "<div>{{ title }}<slot name='description'>{{ description }}</slot><slot name='actions' /></div>" },
  Status: { props: ["label"], template: "<span><slot>{{ label }}</slot></span>" },
  StatusIndicator: { template: "<span />" },
  StatusLabel: { template: "<span><slot /></span>" },
  Button: ButtonStub,
  ConsoleMenu,
  ConsoleDialog: true,
}

const wrappers: Array<{ unmount(): void }> = []
afterEach(() => {
  for (const wrapper of wrappers.splice(0)) wrapper.unmount()
  sessionStorage.clear()
  roomSave.mockClear()
  vi.mocked(useConsoleLiveDocument).mockClear()
  roomReady.value = true
  roomReadOnly.value = null
  vi.useRealTimers()
  setConsoleProject({ origin: "", base: "" })
  route.current.query = {}
})

function chooseLocal(wrapper: ReturnType<typeof shallowMount>): void {
  const menu = wrapper.findAllComponents(ConsoleMenu).find(item => JSON.stringify(item.props("items")).includes("Local only"))!
  const items = (menu.props("items") as Array<Array<{ label: string, onUpdateChecked?: () => void }>>).flat()
  items.find(item => item.label === "Local only")!.onUpdateChecked!()
}

describe("Remote Markdown drafts", () => {
  async function remote(signed?: true) {
    setConsoleProject({ origin: "", base: "/p/site", remote: true })
    const client = { ...createConsoleDocumentsClient("", "content"), get: vi.fn(async () => structuredClone(shared)) }
    const wrapper = shallowMount(ConsoleDocumentEditor, {
      props: { changes: 0, client, collection, documentId: "hello", setup: { live: { definition: "content", signed } } },
      global: { stubs: { ...stubs, ConsoleMarkdownEditor: false } },
    })
    wrappers.push(wrapper)
    await flushPromises()
    return wrapper
  }

  it("keeps the normal draft editor for an older app", async () => {
    const wrapper = await remote()
    expect(useConsoleLiveDocument).not.toHaveBeenCalled()
    expect(wrapper.getComponent({ name: "ConsoleMarkdownEditor" }).props("modelValue")).toBe(shared.body)
  })

  it.each(["stale"] as const)("keeps a copy of unsaved fields and Markdown after a %s reset", async (reason) => {
    const wrapper = await remote(true)
    const [options] = vi.mocked(useConsoleLiveDocument).mock.calls[0]!
    options.onReset({ reason, unsaved: { fields: { title: "Not saved" }, body: "## Local edits" } })
    await flushPromises()
    expect(wrapper.getComponent({ name: "CopyButton" }).props("value")).toContain("Not saved")
    expect(wrapper.getComponent({ name: "CopyButton" }).props("value")).toContain("## Local edits")
    expect(roomSave).not.toHaveBeenCalled()
  })

  it("keeps fields read-only when the room only grants read access", async () => {
    roomReadOnly.value = "access"
    const wrapper = await remote(true)
    expect(wrapper.get("#field-title").element).toHaveProperty("disabled", true)
  })

  it("keeps a joined room when the socket reconnects at the end of the join timeout", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    roomReady.value = false
    const wrapper = await remote(true)
    const [options] = vi.mocked(useConsoleLiveDocument).mock.calls[0]!
    roomReady.value = true
    await vi.advanceTimersByTimeAsync(7_999)
    roomReady.value = false
    await vi.advanceTimersByTimeAsync(1)
    expect(options.room()).toBe("posts/hello")
    roomReady.value = true
    await flushPromises()
    expect(wrapper.getComponent({ name: "ConsoleMarkdownEditor" }).props("live")).toBeTruthy()
  })

  it("joins the signed room and falls back to one editor after eight seconds without a reply", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    roomReady.value = false
    const wrapper = await remote(true)
    const [options] = vi.mocked(useConsoleLiveDocument).mock.calls[0]!
    expect(options).toMatchObject({ definition: "content", baseURL: "/p/site" })
    expect(options.room()).toBe("posts/hello")
    await vi.advanceTimersByTimeAsync(7_999)
    expect(wrapper.text()).toContain("Joining the live session")
    expect(wrapper.get("#field-title").element).toHaveProperty("disabled", true)
    expect(wrapper.get('[data-label="Publish"]').element).toHaveProperty("disabled", true)
    await vi.advanceTimersByTimeAsync(1)
    expect(options.room()).toBeUndefined()
    expect(wrapper.get("#field-title").element).toHaveProperty("disabled", false)
    expect(wrapper.getComponent({ name: "ConsoleMarkdownEditor" }).props("modelValue")).toBe(shared.body)
  })
})

describe("Review a shared Markdown draft", () => {
  const newer = { ...shared, body: "A later save", digest: "room-2" }

  async function open(live: boolean, conflict = false) {
    const stored = { ...shared, conflict: conflict ? { published: "site-1" } : undefined }
    const client = {
      ...createConsoleDocumentsClient("", "content"),
      get: vi.fn(async (_collection: string, _id: string, ref?: "draft" | "published"): Promise<ConsoleDocument> =>
        ref === "published" ? { ...shared, body: "From the site", digest: "site-2" } : stored),
      publish: vi.fn(async () => ({ documents: [], revision: null })),
      schedule: vi.fn(async () => { throw new ConsoleRequestError(409, "Conflict", { code: "WORKSPACE_CONFLICT" }) }),
      save: vi.fn(async () => shared),
    }
    const props = { changes: 0, client, collection, documentId: "hello", setup: live ? { live: { definition: "content" } } : {} }
    const wrapper = shallowMount<typeof ConsoleDocumentEditor, DefineComponent<typeof props>>(ConsoleDocumentEditor, {
      props,
      global: { stubs: { ...stubs, ConsoleMarkdownEditor: false, ConsoleDialog: {
        props: ["open"], template: '<section v-if="open"><slot name="body" /><slot name="footer" /></section>',
      } } },
    })
    wrappers.push(wrapper)
    await flushPromises()
    if (live) {
      room.fields!.value = shared.data
      roomBody.value = shared.body
      await flushPromises()
    }
    return { client, wrapper }
  }

  it("allows an unchanged list in the editor's spelling and preserves meaningful whitespace", async () => {
    await expect(consoleLiveBodyMatches("- First", "* First\n")).resolves.toBe(true)
    await expect(consoleLiveBodyMatches("First", "Second\n")).resolves.toBe(false)
    await expect(consoleLiveBodyMatches("First", "First\u00A0")).resolves.toBe(false)
  })

  it.each([newer, { ...shared, data: { title: "Another title" }, digest: "room-2" }])("requires review when another edit reached the room before the save ($body, $data.title)", async (document) => {
    const { client, wrapper } = await open(true)
    roomSave.mockResolvedValueOnce(document.digest)
    client.get.mockResolvedValue(document)
    await wrapper.get('[data-label="Publish"]').trigger("click")
    await flushPromises()
    expect(roomSave).toHaveBeenCalledOnce()
    expect(client.publish).not.toHaveBeenCalled()
  })

  it.each([shared, newer])("checks the stored draft without saving for a publisher with read-only room access ($digest)", async (document) => {
    roomReadOnly.value = "access"
    const { client, wrapper } = await open(true)
    await wrapper.setProps({ collection: { ...collection, access: { ...collection.access, write: false } } })
    client.get.mockResolvedValue(document)
    await wrapper.get('[data-label="Publish"]').trigger("click")
    await flushPromises()
    expect(roomSave).not.toHaveBeenCalled()
    if (document === shared) expect(client.publish).toHaveBeenCalledWith("posts", [{ id: "hello", digest: shared.digest }])
    else expect(client.publish).not.toHaveBeenCalled()
  })

  it("does not publish another save that arrives between the room acknowledgement and the refresh", async () => {
    const { client, wrapper } = await open(true)
    client.get.mockResolvedValue(newer)
    await wrapper.get('[data-label="Publish"]').trigger("click")
    await flushPromises()
    expect(roomSave).toHaveBeenCalledOnce()
    expect(client.publish).not.toHaveBeenCalled()
  })

  it.each([true, false])("publishes the reviewed draft when it has not changed (live: %s)", async (live) => {
    const { client, wrapper } = await open(live)
    await wrapper.get('[data-label="Publish"]').trigger("click")
    await flushPromises()
    expect(client.publish).toHaveBeenCalledWith("posts", [{ id: "hello", digest: shared.digest }])
  })

  it.each(["editor", "publisher", "solo"])("schedules only the version reviewed when the dialog opened (%s)", async (role) => {
    if (role === "publisher") roomReadOnly.value = "access"
    const { client, wrapper } = await open(role !== "solo")
    const menu = wrapper.findAllComponents(ConsoleMenu).find(item => item.find('[aria-label="More publish options"]').exists())!
    const items = menu.props("items") as Array<Array<{ onSelect: () => Promise<void> }>>
    await items[0]![0]!.onSelect()
    client.get.mockResolvedValue(newer)
    await wrapper.setProps({ changes: 1 })
    await flushPromises()
    await wrapper.get('[data-label="Schedule"]').trigger("click")
    await flushPromises()
    expect(roomSave).toHaveBeenCalledTimes(role === "editor" ? 1 : 0)
    expect(client.schedule).toHaveBeenCalledWith("posts", expect.any(String), [{ digest: shared.digest, id: "hello" }])
  })

  it.each([true, false])("compares and keeps the current Markdown when the site changed (live: %s)", async (live) => {
    const { client, wrapper } = await open(live, true)
    await wrapper.get("header button").trigger("click")
    await flushPromises()
    expect(wrapper.getComponent(ConsoleDocumentDiff).props()).toMatchObject({ after: { body: shared.body, data: shared.data } })
    await wrapper.get('[data-label="Keep my draft"]').trigger("click")
    await flushPromises()
    expect(client.save).toHaveBeenCalledWith("posts", "hello", expect.objectContaining({ body: shared.body, data: shared.data, ifDigest: shared.digest, ifPublishedDigest: "site-2" }))
  })

  it("asks for another comparison when someone edits the room while the site diff is open", async () => {
    const { client, wrapper } = await open(true, true)
    await wrapper.get("header button").trigger("click")
    await flushPromises()
    client.get.mockResolvedValueOnce(newer).mockResolvedValueOnce(newer)
    roomSave.mockResolvedValueOnce(newer.digest).mockResolvedValueOnce(newer.digest)
    await wrapper.get('[data-label="Keep my draft"]').trigger("click")
    await flushPromises()
    expect(client.save).not.toHaveBeenCalled()
    expect(wrapper.getComponent(ConsoleDocumentDiff).props()).toMatchObject({ after: { body: newer.body } })
  })
})

describe("Local only from a live room", () => {
  it("keeps the body typed after the room took its save", async () => {
    const client = { ...createConsoleDocumentsClient("", "content"), get: vi.fn(async () => structuredClone(shared)) }
    const wrapper = shallowMount(ConsoleDocumentEditor, {
      props: { changes: 0, client, collection, documentId: "hello", setup: { live: { definition: "content" } } },
      global: { stubs: { ...stubs, ConsoleMarkdownEditor: false } },
    })
    wrappers.push(wrapper)
    await flushPromises()
    room.fields!.value = { title: "Shared" }
    await flushPromises()
    roomBody.value = "Saved by the room, and typed after the save"
    chooseLocal(wrapper)
    await flushPromises()

    expect(roomSave).toHaveBeenCalledOnce()
    expect(wrapper.getComponent({ name: "ConsoleMarkdownEditor" }).props("modelValue")).toBe(roomBody.value)
    const stored = readConsoleLocalDraft(sessionStorage, "posts", "hello")
    expect(stored?.base).toBe("room-1")
    expect(stored?.start.body).toBe(shared.body)
    expect(stored?.version.body).toBe(roomBody.value)
    expect(wrapper.text()).toContain("Local edits · not saved")
  })

  it("keeps fields and body typed while the room save is pending as local edits", async () => {
    const client = { ...createConsoleDocumentsClient("", "content"), get: vi.fn(async () => structuredClone(shared)), save: vi.fn() }
    const wrapper = shallowMount(ConsoleDocumentEditor, {
      props: { changes: 0, client, collection, documentId: "hello", setup: { live: { definition: "content" } } },
      global: { stubs: { ...stubs, ConsoleMarkdownEditor: false } },
    })
    wrappers.push(wrapper)
    await flushPromises()
    room.fields!.value = { title: "Shared" }
    await flushPromises()
    let finishSave!: (digest: string) => void
    roomSave.mockImplementationOnce(() => new Promise(resolve => (finishSave = resolve)))
    roomBody.value = shared.body
    chooseLocal(wrapper)
    await flushPromises()
    room.fields!.value = { title: "Typed during the save" }
    roomBody.value = "Saved by the room, then typed during the save"
    await flushPromises()
    finishSave("room-1")
    await flushPromises()

    const stored = readConsoleLocalDraft(sessionStorage, "posts", "hello")
    expect(stored?.base).toBe("room-1")
    expect(stored?.start).toEqual({ body: shared.body, data: shared.data })
    expect(stored?.version).toEqual({ body: roomBody.value, data: { title: "Typed during the save" } })
    expect(wrapper.text()).toContain("Local edits · not saved")
    const apply = wrapper.findAll("button").find(button => button.attributes("data-label") === "Apply to shared draft")!
    expect(apply.attributes("disabled")).toBeUndefined()
    expect(client.save).not.toHaveBeenCalled()
  })

  it("names the digest the room save stored, so a draft saved after it makes Apply compare", async () => {
    const moved: ConsoleDocument = { ...shared, body: "Saved by Ben after the room", digest: "ben-2" }
    const client = {
      ...createConsoleDocumentsClient("", "content"),
      get: vi.fn(async () => structuredClone(shared)),
      save: vi.fn(async (_collection: string, _id: string, _input: { ifDigest?: string | null }): Promise<ConsoleDocument> => {
        throw new ConsoleRequestError(409, "Conflict", { code: "WORKSPACE_CONFLICT", details: {} })
      }),
    }
    const wrapper = shallowMount(ConsoleDocumentEditor, {
      props: { changes: 0, client, collection, documentId: "hello", setup: { live: { definition: "content" } } },
      global: { stubs: { ...stubs, ConsoleMarkdownEditor: false } },
    })
    wrappers.push(wrapper)
    await flushPromises()
    client.get.mockImplementation(async () => structuredClone(moved))
    roomBody.value = "Typed in the room"
    chooseLocal(wrapper)
    await flushPromises()

    expect(readConsoleLocalDraft(sessionStorage, "posts", "hello")?.base).toBe("room-1")
    expect(wrapper.text()).toContain("Someone saved the shared draft after your local edits started")
    await wrapper.findAll("button").find(button => button.attributes("data-label") === "Apply to shared draft")!.trigger("click")
    await flushPromises()
    expect(client.save).toHaveBeenCalledOnce()
    expect(client.save.mock.calls[0]![2]).toMatchObject({ ifDigest: "room-1" })
    expect(readConsoleLocalDraft(sessionStorage, "posts", "hello")?.version.body).toBe("Typed in the room")
  })

  it("starts unchanged when nothing was typed during the room save", async () => {
    const client = { ...createConsoleDocumentsClient("", "content"), get: vi.fn(async () => structuredClone(shared)) }
    const wrapper = shallowMount(ConsoleDocumentEditor, {
      props: { changes: 0, client, collection, documentId: "hello", setup: { live: { definition: "content" } } },
      global: { stubs: { ...stubs, ConsoleMarkdownEditor: false } },
    })
    wrappers.push(wrapper)
    await flushPromises()
    room.fields!.value = { title: "Shared" }
    await flushPromises()
    roomBody.value = shared.body
    chooseLocal(wrapper)
    await flushPromises()
    expect(wrapper.text()).toContain("Local only")
    expect(wrapper.text()).not.toContain("Local edits · not saved")
  })

  it("shows the room body on screen when the preview opens again, after typing while it was closed", async () => {
    const client = { ...createConsoleDocumentsClient("", "content"), get: vi.fn(async () => ({ ...structuredClone(shared), url: "/blog/hello" })) }
    const wrapper = shallowMount(ConsoleDocumentEditor, {
      props: { changes: 0, client, collection, documentId: "hello", setup: { live: { definition: "content" } } },
      global: { stubs: { ...stubs, ConsoleMarkdownEditor: false } },
    })
    wrappers.push(wrapper)
    await flushPromises()
    room.fields!.value = { title: "Shared" }
    await flushPromises()
    const editor = wrapper.getComponent({ name: "ConsoleMarkdownEditor" })
    const previewBody = () => (wrapper.findComponent({ name: "ConsoleDocumentPreview" }).props("document") as { body?: string }).body
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    const typed = async (body: string) => {
      roomBody.value = body
      editor.vm.$emit("change")
      await vi.advanceTimersByTimeAsync(300)
      await flushPromises()
    }

    const workbench = wrapper.getComponent({ name: "Workbench" })
    workbench.vm.$emit("update:panelOpen", false)
    await flushPromises()
    roomBody.value = "Typed before the preview opened"
    route.current.query = { preview: null }
    await flushPromises()
    expect(previewBody()).toBe("Typed before the preview opened")
    await typed("Typed with the preview open")
    expect(previewBody()).toBe("Typed with the preview open")

    workbench.vm.$emit("update:panelOpen", false)
    route.current.query = {}
    await flushPromises()
    expect(wrapper.findComponent({ name: "ConsoleDocumentPreview" }).exists()).toBe(false)
    await typed("Typed while the preview was closed")
    roomBody.value = "Typed while the preview was closed, then edited by Ben"
    route.current.query = { preview: null }
    await flushPromises()
    expect(previewBody()).toBe("Typed while the preview was closed, then edited by Ben")
    expect(roomSave).not.toHaveBeenCalled()
  })

  it.each(["json", "yaml"] as const)("never loads client/live when opening a %s document", async (format) => {
    roomOpen.mockClear()
    const nonBodyCollection: ConsoleDocumentCollection = {
      access: { read: true, write: true, publish: true },
      format,
      label: "Settings",
      name: "settings",
      path: `settings.${format}`,
      schema: { type: "object", properties: { title: { type: "string" } } },
      titleField: "title",
    }
    const nonBodyDocument: ConsoleDocument = {
      body: "",
      collection: "settings",
      data: { title: "Site" },
      digest: "d1",
      id: "main",
      path: `settings.${format}`,
      revision: "r1",
      state: "published",
      updatedAt: null,
    }
    const client = { ...createConsoleDocumentsClient("", "content"), get: vi.fn(async () => structuredClone(nonBodyDocument)) }
    const wrapper = shallowMount(ConsoleDocumentEditor, {
      props: { changes: 0, client, collection: nonBodyCollection, documentId: "main", setup: { live: { definition: "content" } } },
      global: { stubs },
    })
    wrappers.push(wrapper)
    await flushPromises()
    expect(roomOpen).not.toHaveBeenCalled()
  })
})

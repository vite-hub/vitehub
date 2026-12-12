// @vitest-environment happy-dom
import { enableAutoUnmount, flushPromises, mount } from "@vue/test-utils"
import { createMemoryHistory, createRouter } from "vue-router"
import { afterEach, expect, it, vi } from "vitest"

import { operationRpcRequest, operationRpcResponse } from "../../internal/test-utils/operation-rpc.ts"
import { useConsoleToast } from "../src/console/runtime/client/toast"
import KV from "../src/console/runtime/components/console-kv.vue"

enableAutoUnmount(afterEach)
const { toasts, remove } = useConsoleToast()
afterEach(() => {
  vi.unstubAllGlobals()
  for (const toast of toasts.value) remove(toast.id)
})

function gate() {
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  return { pending, release }
}

async function startSave(options: { fail?: boolean, pendingRead?: boolean } = {}) {
  const save = gate()
  const read = gate()
  let saved = false
  let signal: AbortSignal | null | undefined
  const calls: ReturnType<typeof operationRpcRequest>[] = []
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    const call = operationRpcRequest(init.body)
    calls.push(call)
    const { input, operation } = call
    const reply = (value: unknown) => operationRpcResponse(init.body, { ok: true, value })
    if (operation === "sections.list") return reply({ sections: ["kv"] })
    if (!input || typeof input !== "object" || !("store" in input)) throw new Error("Missing KV store")
    const { store } = input
    if (operation === "kv.list") return reply({ keys: ["first", "second"], store, stores: ["default", "other"] })
    if (operation === "kv.set") {
      await save.pending
      if (options.fail) return operationRpcResponse(init.body, { ok: false, code: "KV_WRITE_FAILED", message: "Write failed", status: 500 })
      saved = true
      return reply({ created: false, key: "first", store, type: "string" })
    }
    if (operation !== "kv.get" || !("key" in input)) throw new Error("Expected a KV read")
    const { key } = input
    if (options.pendingRead && key === "second") {
      signal = init.signal
      await read.pending
    }
    const value = saved && key === "first" && store === "default" ? "saved value" : `${store}:${key}`
    return reply({ editable: true, found: true, key, store, type: "string", value })
  })

  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/kv", component: KV }] })
  await router.push("/kv")
  const wrapper = mount(KV, {
    props: { agentsBase: "/agents", definitionsBase: "/definitions", kvBase: "/_vitehub/api/kv", searchBase: "/search", sectionsBase: "/_vitehub/api/sections" },
    global: { plugins: [router], stubs: { ConsoleSearch: true, ConsolePageHeader: true, ConsolePageToolbar: true, ConsoleConfirm: true, Icon: true } },
  })
  async function edit(expected: string, draft: string) {
    await vi.waitFor(() => expect(wrapper.get("pre").text()).toBe(expected))
    await wrapper.get('[aria-label="Edit value"]').trigger("click")
    await wrapper.get("textarea").setValue(draft)
  }

  await edit("default:first", "saved value")
  await wrapper.get('section[aria-label="Value"] button[data-variant="solid"]').trigger("click")
  await vi.waitFor(() => expect(calls.at(-1)).toEqual({ operation: "kv.set", input: { key: "first", store: "default", value: "saved value" } }))
  async function finish() {
    save.release()
    await flushPromises()
  }
  return { calls, edit, finish, read, router, signal: () => signal, wrapper }
}

it("refreshes the saved value in the original editor", async () => {
  const { finish, wrapper } = await startSave()
  await finish()
  expect(wrapper.get("pre").text()).toBe("saved value")
})

it("shows a failure in the original editor and leaves its draft intact", async () => {
  const { finish, wrapper } = await startSave({ fail: true })
  await finish()
  expect(wrapper.get('[role="alert"]').text()).toBe("Write failed")
  expect(wrapper.get("textarea").element).toHaveProperty("value", "saved value")
})

it("does not cancel the next key's pending read when a save finishes", async () => {
  const { finish, read, signal, wrapper } = await startSave({ pendingRead: true })
  await wrapper.get('button[title="second"]').trigger("click")
  await vi.waitFor(() => expect(signal()?.aborted).toBe(false))
  await finish()
  expect(signal()?.aborted).toBe(false)
  read.release()
  await vi.waitFor(() => expect(wrapper.get("pre").text()).toBe("default:second"))
})

it.each([
  { name: "another key", key: "second", store: "default" },
  { name: "another store", key: "first", store: "other" },
  { name: "the same key reopened", key: "first", store: "default" },
  { name: "another key after a failed save", key: "second", store: "default", fail: true },
])("preserves the draft for $name", async ({ key, store, fail }) => {
  const { calls, edit, finish, router, wrapper } = await startSave({ fail })
  if (store === "other") await router.push({ query: { store, key } })
  else {
    await wrapper.get('button[title="second"]').trigger("click")
    if (key === "first") await wrapper.get('button[title="first"]').trigger("click")
  }
  await edit(`${store}:${key}`, "unsaved edit")
  const count = calls.length
  await finish()
  expect(wrapper.get("textarea").element).toHaveProperty("value", "unsaved edit")
  expect(wrapper.find('[role="alert"]').exists()).toBe(false)
  expect(calls).toHaveLength(count)
  if (fail) expect(toasts.value.at(-1)).toMatchObject({ error: true, title: "Couldn't save first in default. Write failed" })
})

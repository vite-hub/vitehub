// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils"
import { createMemoryHistory, createRouter } from "vue-router"
import { expect, it, onTestFinished, vi } from "vitest"

import Browser from "../src/console/runtime/components/console-workspace-browser.vue"
import { stubConsoleRpc } from "./support/console-fetch"

const workspace = {
  repository: "bot", revision: "rev-2", paths: ["README.md"],
  base: { ref: "main", revision: "rev-1" },
  changes: [{ path: "README.md", status: "added" }],
}

async function openFile() {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/workspaces", component: {} }] })
  await router.push("/workspaces?definition=bot")
  const wrapper = mount(Browser, {
    props: { base: "/_vitehub/api/workspace-files", name: "bot" },
    global: { plugins: [router], stubs: { Icon: true, ConsoleFileTree: true, ConsoleFileDiff: true, ConsoleTooltip: true } },
  })
  onTestFinished(() => wrapper.unmount())
  await vi.waitFor(() => expect(wrapper.text()).toContain("Changes since main"))
  await wrapper.get('button[title="Open README.md"]').trigger("click")
  await flushPromises()
  expect(router.currentRoute.value.query.file).toBe("README.md")
  return { wrapper, router }
}

it("clears a file error on Back and reopens the file on Forward", async () => {
  const calls = stubConsoleRpc(
    { ok: true, value: workspace },
    { ok: false, code: "STORAGE_ERROR", message: "Storage unavailable", status: 503 },
    { ok: true, value: { path: "README.md", revision: "rev-2", content: "docs", size: 4 } },
  )
  const { wrapper, router } = await openFile()
  await vi.waitFor(() => expect(wrapper.get('[role="alert"]').text()).toContain("Couldn't open this file"))
  router.back()
  await flushPromises()
  expect(router.currentRoute.value.query).toEqual({ definition: "bot" })
  expect(wrapper.text()).toContain("Changes since main")
  expect(wrapper.find('[role="alert"]').exists()).toBe(false)
  expect(calls).toHaveLength(2)

  router.forward()
  await vi.waitFor(() => expect(wrapper.get("footer").text()).toContain("4 B"))
  expect(calls[2]).toEqual(calls[1])
})

it("clears a pending file on Back and ignores its late response", async () => {
  let finish!: (value: unknown) => void
  const read = new Promise(resolve => { finish = resolve })
  stubConsoleRpc({ ok: true, value: workspace }, { ok: true, value: read })
  const { wrapper, router } = await openFile()
  expect(wrapper.text()).toContain("Loading file")
  router.back()
  await flushPromises()
  expect(wrapper.text()).toContain("Changes since main")
  finish({ path: "README.md", revision: "rev-2", content: "old", size: 3 })
  await flushPromises()
  expect(wrapper.get("footer").text()).not.toContain("3 B")
})

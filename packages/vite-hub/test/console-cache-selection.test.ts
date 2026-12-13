// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils"
import { createMemoryHistory, createRouter } from "vue-router"
import { expect, it, onTestFinished, vi } from "vitest"

import { parseConsoleNavigation, seedConsoleNavigation } from "../src/console/runtime/client/sections"
import Cache from "../src/console/runtime/components/console-cache.vue"
import { stubConsoleRpc } from "./support/console-fetch"

const stars = { key: "stars:vue.json" }
const visits = { key: "visits:home.json" }

function pendingReply(value: unknown) {
  let finish!: () => void
  const promise = new Promise(resolve => { finish = () => resolve(value) })
  return { promise, finish }
}

async function mountCache() {
  const router = createRouter({ history: createMemoryHistory(), routes: [
    { name: "vitehub-console-cache", path: "/cache", component: {} },
  ] })
  await router.push("/cache?prefix=stars")
  seedConsoleNavigation("/sections", parseConsoleNavigation({ sections: ["cache"] }))
  const wrapper = mount(Cache, {
    props: { agentsBase: "/agents", definitionsBase: "/definitions", kvBase: "/kv", searchBase: "/search", sectionsBase: "/sections" },
    global: { plugins: [router], stubs: {
      Icon: true, ConsoleSearch: true, ConsoleConfirm: true, ConsolePageHeader: true,
      ConsoleTooltip: { template: "<slot />" },
    } },
  })
  onTestFinished(() => wrapper.unmount())
  await vi.waitFor(() => expect(wrapper.get("nav button").attributes("aria-current")).toBe("true"))
  return { wrapper, router }
}

it("hides the previous rows and their invalidate actions as soon as a new prefix is submitted", async () => {
  const next = pendingReply({ entries: [visits] })
  const calls = stubConsoleRpc(
    { ok: true, value: { entries: [stars], cursor: stars.key } },
    { ok: true, value: { ...stars, entry: stars, found: true, value: "42" } },
    { ok: true, value: next.promise },
    { ok: true, value: { ...visits, entry: visits, found: true, value: "105" } },
  )
  const { wrapper, router } = await mountCache()
  expect(wrapper.get("code").text()).toBe("42")
  expect(wrapper.text()).toContain("Invalidate prefix")
  await wrapper.get('input[aria-label="Key prefix"]').setValue("visits")
  await wrapper.get("form").trigger("submit")
  await flushPromises()
  expect(calls[2]).toEqual({ operation: "cache.list", input: { prefix: "visits" } })
  expect(wrapper.find("nav button").exists()).toBe(false)
  expect(wrapper.find('[aria-label="Invalidate entry"]').exists()).toBe(false)
  expect(wrapper.text()).not.toContain("Invalidate prefix")
  expect(wrapper.text()).not.toContain(stars.key)
  next.finish()
  await flushPromises()
  expect(calls[3]).toEqual({ operation: "cache.get", input: visits })
  expect(router.currentRoute.value.query).toEqual({ prefix: "visits", key: visits.key })
  expect(wrapper.get("code").text()).toBe("105")
})

it("ignores an old value that finishes after navigation to a prefix with no matches", async () => {
  const old = pendingReply({ ...stars, entry: stars, found: true, value: "42" })
  stubConsoleRpc(
    { ok: true, value: { entries: [stars] } },
    { ok: true, value: old.promise },
    { ok: true, value: { entries: [] } },
  )
  const { wrapper, router } = await mountCache()
  await router.push("/cache?prefix=visits")
  await flushPromises()
  expect(wrapper.text()).toContain("No entries start with")
  expect(wrapper.find('section[aria-label="Entry"] [aria-busy]').exists()).toBe(false)
  old.finish()
  await flushPromises()
  expect(wrapper.find("code").exists()).toBe(false)
})

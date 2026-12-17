// @vitest-environment happy-dom
import { mount } from "@vue/test-utils"
import { expect, it, vi } from "vitest"
import { createMemoryHistory, createRouter } from "vue-router"

import { createConsoleDocumentsClient } from "../src/console/runtime/client/documents"
import ConsoleCheckbox from "../src/console/runtime/components/console-checkbox.vue"
import ConsoleDocumentPublish from "../src/console/runtime/components/console-document-publish.vue"
import { ButtonStub } from "./console-button"
import { documentStubs } from "./console-document-stubs"

import type { ConsoleDocumentCollection, ConsoleDocumentOverview } from "../src/console/runtime/client/documents"

const collection: ConsoleDocumentCollection = {
  access: { read: true, write: true, publish: true },
  components: [{ name: "banner", label: "Banner", props: {}, kind: "block" }],
  label: "Pages",
  name: "pages",
  path: "pages/*.md",
  schema: { type: "object", properties: {} },
}

function overview(digest: string): ConsoleDocumentOverview {
  return {
    activity: [],
    collections: [{
      name: "pages",
      states: { draft: 0, changed: 1, deleted: 0, published: 0 },
      changes: [{ id: "pricing", state: "changed", title: "Pricing", digest, updatedAt: null }],
    }],
  }
}

function review(publish = true) {
  const client = createConsoleDocumentsClient("", "content")
  client.get = async (name, id, ref) => ({
    body: ref === "published" ? "## Pricing" : "### Pricing",
    collection: name, data: {}, digest: ref ?? "first", id, path: "pages/pricing.md",
    revision: "revision", state: ref === "published" ? "published" : "changed", updatedAt: null,
  })
  return mount(ConsoleDocumentPublish, {
    props: { client, collections: [{ ...collection, access: { ...collection.access, publish } }], overview: overview("first"), loading: false, section: "content" },
    global: {
      plugins: [createRouter({ history: createMemoryHistory(), routes: [] })],
      stubs: { ...documentStubs, ConsoleCheckbox: true, Button: ButtonStub, Status: true },
    },
  })
}

it("keeps an unchanged selection and leaves a replacement digest unchecked until selected", async () => {
  const wrapper = review()
  await wrapper.setProps({ overview: overview("first") })
  expect(wrapper.text()).toContain("Publish 1 change")
  await wrapper.setProps({ overview: overview("second") })
  expect(wrapper.getComponent(ConsoleCheckbox).props("modelValue")).toBe(false)
  expect(wrapper.get("button").attributes("disabled")).toBeDefined()
  wrapper.getComponent(ConsoleCheckbox).vm.$emit("update:modelValue", true)
  await wrapper.vm.$nextTick()
  expect(wrapper.text()).toContain("Publish 1 change")
  wrapper.unmount()
})

it("shows writers the changed Markdown heading without publish controls", async () => {
  const wrapper = review(false)
  await vi.waitFor(() => expect(wrapper.get("ins").text()).toBe("###"))
  expect(wrapper.get("del").text()).toBe("##")
  expect(wrapper.findComponent(ConsoleCheckbox).exists()).toBe(false)
  expect(wrapper.find("button").exists()).toBe(false)
  wrapper.unmount()
})

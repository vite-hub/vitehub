// @vitest-environment happy-dom

import * as workspace from "@vite-hub/ui/workspace"
import { mount } from "@vue/test-utils"
import * as vueuse from "@vueuse/core"
import { expect, it, onTestFinished } from "vitest"
import * as vue from "vue"
import { renderToString } from "vue/server-renderer"

import * as playground from "../runtime/app/utils/docs-playground.ts"
import * as navigation from "../src/navigation.ts"
import { readDocsSeoPage } from "../src/seo-audit.ts"
import { compileRuntimeSfc, evalCjs } from "./support/vue-vm.ts"

const outputText = compileRuntimeSfc("components/DocsPlayground.vue")

function loadPlayground(Workspace: vue.Component = workspace.Workspace) {
  return evalCjs<{ default: vue.Component }>(outputText, {
    vue,
    "@vite-hub/ui/workspace": { ...workspace, Workspace },
    "@vite-hub/web-container": { fetchSnapshot: () => new Uint8Array() },
    "@vite-hub/web-container/connect": { defineConnect: () => undefined },
    "@vueuse/core": vueuse,
    "#docs/navigation": navigation,
    "../composables/headerActions": { docsFilesFooterKey: Symbol("files-footer") },
    "../utils/docs-playground": playground,
  }, {
    ...vue,
    useDocsConfig: () => ({ appBase: "/", site: { name: "Acme" } }),
    useDocsKitCss: () => {},
    useRoute: () => ({ query: {} }),
    useRouter: () => ({ replace: () => {} }),
  }).default
}

const response = { page: { path: "/try", sourceTitle: "Playground", tagline: null }, document: { nodes: [] } }
const examples = [{ id: "page", label: "A page", files: { "index.html": "<p>Hi</p>" } }]
const app = { layout: "playground", examples, port: 3000 }
const rendered = { ...app, render: async () => ({ default: async () => ({ html: "" }) }) }
const global = { stubs: { DocsMarkdown: true } }

it.each([["an app", app], ["a render function", rendered]])("prerenders one h1 with the page title for a playground of %s", async (_runner, data) => {
  const html = await renderToString(vue.createSSRApp(loadPlayground(), { response, data }).component("DocsMarkdown", { render: () => null }))
  expect(readDocsSeoPage("/try", html, "https://acme.dev")).toMatchObject({ h1: 1, headingSkip: null })
  expect(html).toMatch(/<h1[^>]*>Playground<\/h1>/)
})

it("keeps one h1 when the workspace opens over the title of the gate", async () => {
  const Workspace = vue.defineComponent({
    props: { open: Boolean },
    emits: ["update:open"],
    setup: (props, { slots }) => () => props.open ? vue.h("section") : vue.h("div", slots.intro?.({ example: examples[0] })),
  })
  const wrapper = mount(loadPlayground(Workspace), { global, props: { response, data: app } })
  onTestFinished(() => { wrapper.unmount() })
  expect(wrapper.findAll("h1").map(heading => heading.classes("sr-only"))).toEqual([false])
  await wrapper.getComponent(Workspace).vm.$emit("update:open", true)
  await vue.nextTick()
  expect(wrapper.findAll("h1").map(heading => [heading.text(), heading.classes("sr-only")])).toEqual([["Playground", true]])
})

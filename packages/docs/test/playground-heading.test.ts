// @vitest-environment happy-dom

import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { runInNewContext } from "node:vm"

import * as workspace from "@vite-hub/ui/workspace"
import { mount } from "@vue/test-utils"
import * as vueuse from "@vueuse/core"
import { ModuleKind, ScriptTarget, transpileModule } from "typescript"
import { expect, it } from "vitest"
import * as vue from "vue"
import { compileScript, parse } from "vue/compiler-sfc"
import { renderToString } from "vue/server-renderer"

import * as playground from "../runtime/app/utils/docs-playground.ts"
import * as navigation from "../src/navigation.ts"
import { readDocsSeoPage } from "../src/seo-audit.ts"

const filename = resolve(import.meta.dirname, "../runtime/app/components/DocsPlayground.vue")
const script = compileScript(parse(readFileSync(filename, "utf8"), { filename }).descriptor, { id: filename, inlineTemplate: true }).content
const { outputText } = transpileModule(script, { compilerOptions: { module: ModuleKind.CommonJS, target: ScriptTarget.ESNext } })

function loadPlayground(Workspace: vue.Component = workspace.Workspace) {
  const exports: { default?: vue.Component } = {}
  const imports: Record<string, unknown> = {
    vue,
    "@vite-hub/ui/workspace": { ...workspace, Workspace },
    "@vite-hub/web-container": { fetchSnapshot: () => new Uint8Array() },
    "@vite-hub/web-container/connect": { defineConnect: () => undefined },
    "@vueuse/core": vueuse,
    "#docs/navigation": navigation,
    "../composables/headerActions": { docsFilesFooterKey: Symbol("files-footer") },
    "../utils/docs-playground": playground,
  }
  runInNewContext(outputText, {
    ...vue,
    exports,
    require: (id: string) => imports[id],
    useDocsConfig: () => ({ appBase: "/", site: { name: "Acme" } }),
    useDocsKitCss: () => {},
    useRoute: () => ({ query: {} }),
    useRouter: () => ({ replace: () => {} }),
  })
  return exports.default!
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
  expect(wrapper.findAll("h1").map(heading => heading.classes("sr-only"))).toEqual([false])
  await wrapper.getComponent(Workspace).vm.$emit("update:open", true)
  await vue.nextTick()
  expect(wrapper.findAll("h1").map(heading => [heading.text(), heading.classes("sr-only")])).toEqual([["Playground", true]])
  wrapper.unmount()
})

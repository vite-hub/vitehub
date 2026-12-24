import { readFileSync } from "node:fs"
import { resolve } from "node:path"

import { expect, it, vi } from "vitest"
import * as vue from "vue"
import { compileScript, compileTemplate, parse } from "vue/compiler-sfc"
import * as serverRenderer from "vue/server-renderer"

import { evalTsModule, loadRuntimeComponent } from "./support/vue-vm.ts"

function compile(file: string, ssr: boolean): vue.ComponentOptions {
  const filename = resolve(import.meta.dirname, "../runtime/app", file)
  const { descriptor } = parse(readFileSync(filename, "utf8"), { filename })
  const script = descriptor.script || descriptor.scriptSetup ? compileScript(descriptor, { id: "test", isProd: true }) : undefined
  const template = descriptor.template
    ? compileTemplate({ source: descriptor.template.content, filename, id: "test", ssr, isProd: true, compilerOptions: { comments: false, bindingMetadata: script?.bindings } }).code
    : ""
  const source = `${(script?.content ?? "export default {}").replace("export default", "const component =")}\n${template}\nexport default component`
  const exports = evalTsModule<{ default?: vue.ComponentOptions, render?: vue.ComponentOptions["render"], ssrRender?: vue.ComponentOptions["ssrRender"] }>(
    source,
    { vue, "vue/server-renderer": serverRenderer },
    { ...vue },
  )
  return { ...exports.default, ...exports.render && { render: exports.render }, ...exports.ssrRender && { ssrRender: exports.ssrRender } }
}

it("renders the same empty placeholder on the server and in the browser when the assistant is off", async () => {
  const server = await serverRenderer.renderToString(vue.createSSRApp(compile("assistant/DocsAssistantOff.vue", true)))
  const browser = await serverRenderer.renderToString(vue.createSSRApp({ ...compile("assistant/DocsAssistantOff.vue", false), ssrRender: undefined }))
  expect(server).toBe(browser)
})

it.each([false, true])("renders an HTML-only block's HTML on the server the same as in the browser (inline=%s)", async (inline) => {
  const props = { rendered: '<mark class="cr-sg">npm</mark>', block: "suggestion", inline }
  const server = await serverRenderer.renderToString(vue.createSSRApp(compile("components/content/ComarkHtml.vue", true), props))
  const browser = await serverRenderer.renderToString(vue.createSSRApp({ ...compile("components/content/ComarkHtml.vue", false), ssrRender: undefined }, props))
  const tag = inline ? "span" : "div"
  expect(server).toBe(`<${tag} class="comark-html" data-block="suggestion"><mark class="cr-sg">npm</mark></${tag}>`)
  expect(server).toBe(browser)
})

it.each([true, false])("loads only the first example when rendering a tab group (ssr=%s)", async (ssr) => {
  const Examples = loadRuntimeComponent(
    "components/content/Examples.vue",
    { "vue/server-renderer": serverRenderer, "@vite-hub/ui": vue },
    {},
    { id: "examples", isProd: true, templateOptions: { ssr } },
  )
  const first = vi.fn(async () => ({ render: () => vue.h("p", "First preview") }))
  const second = vi.fn(async () => ({ render: () => vue.h("p", "Second preview") }))
  const examples = [vue.defineAsyncComponent(first), vue.defineAsyncComponent(second)]
  const app = vue.createSSRApp({ render: () => vue.h(Examples, null, { default: () => examples.map(example => vue.h(example)) }) })

  const html = await serverRenderer.renderToString(app)
  expect(html).toContain("First preview")
  expect(html).not.toContain("Second preview")
  expect(first).toHaveBeenCalledOnce()
  expect(second).not.toHaveBeenCalled()
})

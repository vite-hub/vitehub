// @vitest-environment happy-dom

import { expect, it } from "vitest"
import * as vue from "vue"
import * as serverRenderer from "vue/server-renderer"

import { loadRuntimeComponent } from "./support/vue-vm.ts"

const compile = () => loadRuntimeComponent("components/content/ComarkHtml.vue", {}, { document }, { id: "comark-html" })

it("gives the scripts it runs after hydration the page's nonce", async () => {
  const entry = document.createElement("script")
  entry.setAttribute("nonce", "")
  Object.defineProperty(entry, "nonce", { value: "abc" })
  document.head.append(entry)
  const props = { rendered: "<script>window.ran = true</script>", block: "quiz" }
  const container = document.createElement("div")
  container.innerHTML = await serverRenderer.renderToString(vue.createSSRApp(compile(), props))
  document.body.append(container)

  vue.createSSRApp(compile(), props).mount(container)

  expect(container.querySelector("script")!.nonce).toBe("abc")
})

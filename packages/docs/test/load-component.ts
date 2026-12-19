import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { runInNewContext } from "node:vm"

import { Button, Icon, SidebarFooter, Tooltip } from "@vite-hub/ui"
import { ModuleKind, ScriptTarget, transpileModule } from "typescript"
import * as vue from "vue"
import { compileScript, parse } from "vue/compiler-sfc"

import * as primitiveRail from "../src/primitive-rail.ts"

const NuxtLink = vue.defineComponent({
  props: { to: String },
  setup: (props, { slots }) => () => vue.h("a", { href: props.to }, slots.default?.()),
})

export function loadComponent(name: string, globals: Record<string, unknown> = {}) {
  const filename = resolve(import.meta.dirname, "../runtime/app/components", `${name}.vue`)
  const script = compileScript(parse(readFileSync(filename, "utf8"), { filename }).descriptor, { id: filename, inlineTemplate: true }).content
  const { outputText } = transpileModule(script, { compilerOptions: { module: ModuleKind.CommonJS, target: ScriptTarget.ESNext } })
  const exports: { default?: vue.Component } = {}
  const imports: Record<string, unknown> = {
    vue,
    "@vite-hub/ui": { Button, Icon, SidebarFooter, Tooltip },
    "#components": { NuxtLink },
    "#docs/primitive-rail": primitiveRail,
    "#docs/navigation": { docsRailEntries: () => [], docsStartPage: () => null },
    "../composables/headerActions": { docsFilesFooterKey: Symbol(), useDocsHeaderActionsTarget: () => vue.ref(null) },
    "../utils/docs-search": { prefetchDocsSearch: () => {} },
  }
  runInNewContext(outputText, { ...vue, ...globals, exports, require: (id: string) => imports[id] })
  return exports.default!
}

import { Button, Icon, SidebarFooter, Tooltip } from "@vite-hub/ui"
import * as vue from "vue"

import * as primitiveRail from "../src/primitive-rail.ts"
import { loadRuntimeComponent, NuxtLinkStub } from "./support/vue-vm.ts"

export function loadComponent(name: string, globals: Record<string, unknown> = {}) {
  return loadRuntimeComponent(`components/${name}.vue`, {
    "@vite-hub/ui": { Button, Icon, SidebarFooter, Tooltip },
    "#components": { NuxtLink: NuxtLinkStub },
    "#docs/primitive-rail": primitiveRail,
    "#docs/navigation": { docsRailEntries: () => [], docsStartPage: () => null },
    "../composables/headerActions": { docsFilesFooterKey: Symbol(), useDocsHeaderActionsTarget: () => vue.ref(null) },
    "../utils/docs-search": { prefetchDocsSearch: () => {} },
  }, globals)
}

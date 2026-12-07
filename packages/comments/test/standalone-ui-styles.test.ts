import { fileURLToPath } from "node:url"

import { expect, it } from "vitest"

import { standaloneUI } from "../overlay.aliases.ts"

const registryItem = fileURLToPath(new URL("../../ui/registry/marker/Marker.vue", import.meta.url))

it("keeps the CSS imports of the registry items out of the standalone builds", () => {
  const plugins = standaloneUI().flat() as { name?: string, resolveId?: (source: string, importer?: string) => unknown }[]
  const styles = plugins.find(plugin => plugin.name === "vitehub-registry-source-styles")
  expect(styles?.resolveId?.("./marker.css", registryItem)).toMatchObject({ moduleSideEffects: false })
})

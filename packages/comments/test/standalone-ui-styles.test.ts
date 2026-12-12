import { readFile } from "node:fs/promises"
import { fileURLToPath } from "node:url"

import { expect, it } from "vitest"

import { standaloneUI } from "../overlay.aliases.ts"

const registryItem = fileURLToPath(new URL("../../ui/registry/marker/Marker.vue", import.meta.url))

it("keeps the CSS imports of the registry items out of the standalone builds", () => {
  const plugins = standaloneUI().flat() as { name?: string, resolveId?: (source: string, importer?: string) => unknown }[]
  const styles = plugins.find(plugin => plugin.name === "vitehub-registry-source-styles")
  expect(styles?.resolveId?.("./marker.css", registryItem)).toMatchObject({ moduleSideEffects: false })
})

it("keeps the card corners and draft focus ring in the standalone stylesheet", async () => {
  const overlay = await readFile(new URL("../dist/overlay/overlay.js", import.meta.url), "utf8")
  expect(overlay).toContain("[data-slot=comment-card]{")
  expect(overlay).toContain("[data-corner=bottom-right]")
  expect(overlay).toMatch(/textarea:focus-visible\)\{--vh-card-edge:/)
})

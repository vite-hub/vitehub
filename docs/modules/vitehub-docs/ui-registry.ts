import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import type { Registry } from "../../../packages/ui/registry/registry.ts"
import contract from "../../../packages/ui/contract/api.json" with { type: "json" }

export function uiRegistry(root: string) {
  function catalog(prefix: string) {
    const { items }: Registry = JSON.parse(readFileSync(resolve(root, `public/r/${prefix}registry.json`), "utf8"))
    const byName = new Map(items.map(item => [item.name, item]))
    function needsRelease(name: string): boolean {
      const item = byName.get(name)
      return Boolean(item?.dependencies?.some(dep => dep.startsWith("@vite-hub/ui@>0.17.1"))
        || item?.registryDependencies?.some(dep => needsRelease(dep.replace(/^(@vitehub|\.)\//, "").replace(/\.json$/, ""))))
    }
    return Object.fromEntries(items.filter(item => item.name.startsWith("example-")).map(item => [
      item.name.slice(8), { needsRelease: needsRelease(item.name) },
    ]))
  }
  const api = contract.components.filter(part => part.source.startsWith("registry/")).map(part => ({
    item: part.source.split("/")[1],
    name: part.name,
    props: part.props.map(prop => prop.name),
    events: part.events.map(event => event.name),
    slots: part.slots,
  }))
  return { vue: catalog(""), react: catalog("react/"), svelte: catalog("svelte/"), api }
}

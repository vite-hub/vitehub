import { custom } from "../../src/index.ts"
import type { WorkspaceSource } from "../../src/index.ts"

type KeyedSourceOptions = Omit<WorkspaceSource, "getItem" | "getKeys">

export function keysOf(...keys: string[]) {
  return async () => [...keys]
}

export function contentOf(content: string) {
  return async (key: string) => ({ key, content })
}

export function keyedSource(keys: string[], content: string, options: KeyedSourceOptions = {}) {
  return custom({
    ...options,
    getKeys: keysOf(...keys),
    getItem: contentOf(content),
  })
}

export function resolverSource(options: KeyedSourceOptions, getItem: WorkspaceSource["getItem"] = contentOf("")) {
  return custom({
    ...options,
    getKeys: keysOf(),
    getItem,
  })
}

export function docsDefinition(name: string, docs: WorkspaceSource) {
  return { name, sources: { docs } }
}

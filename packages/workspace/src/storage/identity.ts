import type { WorkspaceStore } from "../core/types.ts"

const aliases = new WeakMap<object, object>()
const stableIdentities = new WeakSet<object>()

export function workspaceStoreIdentity(store: Pick<WorkspaceStore, "getMeta">): object {
  let identity: object = store
  const seen = new Set<object>()
  while (true) {
    const next = aliases.get(identity)
    if (!next || seen.has(next)) return identity
    seen.add(identity)
    identity = next
  }
}

export function registerWorkspaceStoreAlias(alias: WorkspaceStore, store: WorkspaceStore): void {
  const aliasIdentity = workspaceStoreIdentity(alias)
  const storeIdentity = workspaceStoreIdentity(store)
  if (aliasIdentity === storeIdentity) return

  if (stableIdentities.has(aliasIdentity)) aliases.set(storeIdentity, aliasIdentity)
  else {
    aliases.set(aliasIdentity, storeIdentity)
    stableIdentities.add(storeIdentity)
  }
}

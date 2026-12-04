import { workspaceError } from "../core/errors.ts"
import { normalizeWorkspacePath } from "../core/path.ts"

const internalMetaKeyPrefixes = ["source:", "workspace:", "workspace-file-", "loader:"]

export function isInternalWorkspaceMetaKey(key: string): boolean {
  const forms = [key.toLowerCase(), normalizeWorkspacePath(key).toLowerCase()]
  return internalMetaKeyPrefixes.some(prefix => forms.some(form => form.startsWith(prefix)))
}

/** Rejects keys that Workspace internals own. Public `setMeta` calls this before it writes. */
export function assertPublicWorkspaceMetaKey(key: unknown): string {
  if (typeof key !== "string") throw workspaceError("[vitehub] Workspace metadata keys must be strings.")
  if (isInternalWorkspaceMetaKey(key)) {
    throw workspaceError(`[vitehub] Workspace metadata key ${JSON.stringify(key)} is reserved for Workspace internals.`)
  }
  return key
}

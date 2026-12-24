/** The state of a document inside a tenant, in a collection that each tenant overrides. */
export interface ViteHubConsoleDocumentOverrideState {
  /** Whether the document is the base one as is, the tenant's change to it, or only the tenant's. */
  origin?: "base" | "override" | "own"
  /** The base document changed since the tenant's change started. A rebase takes the change. */
  baseChanged?: true
}

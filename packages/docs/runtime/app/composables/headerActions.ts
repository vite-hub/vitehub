import { useState } from "#imports"

export function useDocsHeaderActionsTarget() {
  return useState<string | null>("docs-header-actions-target", () => null)
}

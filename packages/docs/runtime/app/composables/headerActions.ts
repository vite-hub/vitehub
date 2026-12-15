import type { InjectionKey, ShallowRef } from "vue"
import { useState } from "#imports"

export function useDocsHeaderActionsTarget() {
  return useState<string | null>("docs-header-actions-target", () => null)
}

export const docsFilesFooterKey: InjectionKey<ShallowRef<HTMLElement | null>> = Symbol("docs-files-footer")

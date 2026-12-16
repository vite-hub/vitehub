import { onKeyStroke } from "@vueuse/core"
import { useState } from "#imports"

export function useDocsSearchOpen() {
  return useState("docs:search", () => false)
}

export function useDocsShortcut(key: string, run: () => void) {
  onKeyStroke(key, (event) => {
    if (event.defaultPrevented || event.isComposing || event.shiftKey || event.altKey || !(event.metaKey || event.ctrlKey)) return
    event.preventDefault()
    run()
  }, { dedupe: true })
}

import { computed } from "vue"

import { useState } from "#imports"

import { useDocsConfig } from "./docs"

export function useDocsAssistant() {
  const config = useDocsConfig()
  const open = useState("docs-assistant-open", () => false)
  return {
    agent: computed(() => config.assistant ? config.assistant.agent : undefined),
    open,
    toggle: (value = !open.value) => { open.value = value },
  }
}

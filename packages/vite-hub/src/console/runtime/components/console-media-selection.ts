import { ref, shallowRef, watch } from "vue"

import { consoleErrorMessage } from "../client/documents"

import type { Ref } from "vue"
import type { ConsoleMediaClient, ConsoleMediaFile } from "../client/media-library"

export function useConsoleMediaSelection(file: Ref<string | undefined>, client: () => ConsoleMediaClient, fallback?: string) {
  const active = shallowRef<ConsoleMediaFile>()
  const activeError = ref<string>()

  watch([file, client], async ([pathname, currentClient], [, previousClient], onCleanup) => {
    activeError.value = undefined
    if (pathname && active.value?.pathname === pathname && currentClient === previousClient) return
    active.value = undefined
    if (!pathname) return

    let stale = false
    onCleanup(() => { stale = true })
    try {
      const next = await currentClient.get(pathname)
      if (!stale) active.value = next
    }
    catch (error) {
      if (!stale) activeError.value = consoleErrorMessage(error, fallback)
    }
  }, { immediate: true })

  function open(next: ConsoleMediaFile | undefined): void {
    active.value = next
    file.value = next?.pathname
  }

  return { active, activeError, open }
}

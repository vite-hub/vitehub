import { readonly, shallowRef, watch } from "vue"

import { isRetryableConsoleRequestError } from "../client/request"

export function useConsoleConnectionUnavailable(state: () => { errors: unknown[]; pending: boolean }) {
  const unavailable = shallowRef(false)
  watch(state, ({ errors, pending }) => {
    if (unavailable.value && pending) return
    const failures = errors.filter(Boolean)
    unavailable.value = failures.length > 1 && failures.every((error) => {
      return isRetryableConsoleRequestError(error)
    })
  }, { immediate: true, flush: "sync" })
  return readonly(unavailable)
}

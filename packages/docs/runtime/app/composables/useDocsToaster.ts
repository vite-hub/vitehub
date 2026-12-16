import { createToaster, type ToastContent, type Toaster } from "@ui-sdk/vue/toast"
import { inject, onUnmounted, provide, type InjectionKey } from "vue"

const key: InjectionKey<Toaster<ToastContent>> = Symbol("docs-toaster")

export function provideDocsToaster() {
  const toast = createToaster<ToastContent>()
  provide(key, toast)
  onUnmounted(() => toast.dismiss())
  return toast
}

export function useDocsToaster() {
  return inject(key)!
}

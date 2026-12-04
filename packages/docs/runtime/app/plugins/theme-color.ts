import { defineNuxtPlugin, nextTick, ref, useHead, watch } from "#imports"
import { ownsApp } from "#docs/shell"

export default defineNuxtPlugin((nuxtApp) => {
  if (!ownsApp || import.meta.server) return
  const color = ref<string>()
  const read = () => {
    color.value = getComputedStyle(document.documentElement).backgroundColor || undefined
  }
  nuxtApp.hook("app:mounted", read)
  watch(() => nuxtApp.$colorMode?.value, () => nextTick(() => requestAnimationFrame(read)))
  useHead({ meta: [{ name: "theme-color", content: color }] })
})

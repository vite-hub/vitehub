import file from "#docs/kit-css"
import { useHead, useRuntimeConfig } from "#imports"
import { toValue, type MaybeRefOrGetter } from "vue"

export function useDocsKitCss(enabled: MaybeRefOrGetter<boolean> = true) {
  const { baseURL, cdnURL } = useRuntimeConfig().app
  const base = (cdnURL || baseURL).replace(/\/*$/, "/")
  useHead(() => toValue(enabled) && file
    ? { link: [{ key: "vh-docs-kit-css", rel: "stylesheet", href: `${base}_docs/${file}` }] }
    : { link: [] })
}

import file, { names } from "#docs/comark-css"
import { defineNuxtPlugin, useHead, useRuntimeConfig } from "#imports"

export default defineNuxtPlugin(() => {
  const { baseURL, cdnURL } = useRuntimeConfig().app
  const base = (cdnURL || baseURL).replace(/\/*$/, "/")
  const marks = Object.fromEntries(names.map(name => [`data-comark-${name}`, ""]))
  useHead({ link: [{ rel: "stylesheet", href: `${base}_docs/${file}`, tagPriority: "low", ...marks }] })
})

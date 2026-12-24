export default defineNuxtConfig({
  modules: ["vite-hub/nuxt"],
  routeRules: { "/cached": { swr: 60 } },
  compatibilityDate: "2026-11-01",
})

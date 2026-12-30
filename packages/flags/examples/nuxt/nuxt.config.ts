export default defineNuxtConfig({
  modules: ["vite-hub/nuxt", ...process.env.VITEHUB_DOCTOR ? ["vite-doctor/nuxt"] : []],
  routeRules: { "/cached": { swr: 60 } },
  compatibilityDate: "2026-11-01",
})

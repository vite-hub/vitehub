import tailwindcss from "@tailwindcss/vite"

export default defineNuxtConfig({
  modules: ["vite-hub/nuxt"],
  app: { head: { htmlAttrs: { lang: "en" } } },
  css: ["~/assets/main.css"],
  vite: { plugins: [tailwindcss()] },
  vitehub: { console: true },
  compatibilityDate: "2026-11-01",
})

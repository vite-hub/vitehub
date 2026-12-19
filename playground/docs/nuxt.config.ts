export default defineNuxtConfig({
  modules: [
    ["vite-hub/nuxt", { host: "node", agent: true, connections: true, database: true, console: { auth: false } }],
    "@vite-hub/docs/nuxt",
    "vite-doctor/nuxt",
  ],
  docs: {
    site: { name: "Lumen" },
    assistant: true,
  },
  devtools: { enabled: false },
  compatibilityDate: "2026-10-01",
})

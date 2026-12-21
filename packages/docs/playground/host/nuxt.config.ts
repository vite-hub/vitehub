export default defineNuxtConfig({
  modules: ["@vite-hub/docs/nuxt"],
  docs: {
    site: { name: "Host", url: "https://host.example.com" },
    socials: [{ label: "Discord", icon: "i-simple-icons-discord", to: "https://chat.vitehub.dev" }],
    github: { repo: "vite-hub/vitehub", dir: "packages/docs/playground/host/content" },
  },
  compatibilityDate: "2026-11-01",
})

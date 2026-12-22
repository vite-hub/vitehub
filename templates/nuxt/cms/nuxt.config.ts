import tailwindcss from "@tailwindcss/vite"
import { detectHost } from "vite-hub"
import { env } from "vite-hub/env"

export default defineNuxtConfig({
  modules: ["vite-hub/nuxt"],
  app: { head: { htmlAttrs: { lang: "en" } } },
  css: ["~/assets/main.css"],
  vite: { plugins: [tailwindcss()] },
  vitehub: {
    console: true,
    database: detectHost() === "cloudflare" ? true : {
      connection: {
        url: env({ default: "file:.vitehub/data/database/sqlite.db", source: env.source("TURSO_DATABASE_URL"), description: "Set a remote libSQL URL on Vercel. Node defaults to a local SQLite file." }),
        authToken: env({ optional: true, secret: true, source: env.source("TURSO_AUTH_TOKEN"), description: "The token of the Turso database." }),
      },
    },
  },
  compatibilityDate: "2026-11-01",
})

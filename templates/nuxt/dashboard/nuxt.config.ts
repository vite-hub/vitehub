import tailwindcss from "@tailwindcss/vite"
import { env } from "vite-hub/env"

export default defineNuxtConfig({
  modules: ["vite-hub/nuxt", "@ui-sdk/vue/nuxt"],
  css: ["~/assets/css/main.css"],
  components: [{ path: "~/components", extensions: [".vue"] }],
  app: { head: { title: "Dashboard", htmlAttrs: { lang: "en" } } },
  vite: { plugins: [tailwindcss()] },
  vitehub: {
    blob: true,
    cache: { driver: "kv" },
    device: { version: "1" },
    i18n: { locales: ["en", "es"] },
    kv: true,
    mcp: {
      instructions: "The feedback inbox of the team. Call feedback_stats for counts, and feedback_search to read messages.",
    },
    queue: true,
    rateLimit: true,
    env: {
      public: {
        appName: env({ default: "Dashboard" }),
      },
      server: {
        ai: {
          gatewayKey: env({ optional: true, secret: true, source: env.source("AI_GATEWAY_API_KEY"), description: "Real answers from the inbox assistant, through the Vercel AI Gateway. Without it, the AI emulator answers in dev." }),
        },
      },
    },
    observability: {
      service: "dashboard",
      posthog: { apiKey: env({ optional: true, secret: true, source: env.source("POSTHOG_API_KEY"), description: "Sends the app events to PostHog. Without it, events go to the server log." }) },
    },
  },
  compatibilityDate: "2026-11-01",
})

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
        appName: env({ default: "Dashboard", mode: "build" }),
      },
      server: {
        feedbackWebhookUrl: env({ optional: true, source: env.source("FEEDBACK_WEBHOOK_URL") }),
        feedbackWebhookSecret: env({ optional: true, secret: true, source: env.source("FEEDBACK_WEBHOOK_SECRET") }),
      },
    },
    observability: {
      service: "dashboard",
      posthog: { apiKey: env({ optional: true, secret: true, source: env.source("POSTHOG_API_KEY") }) },
    },
    agent: {
      models: {
        emulate: {
          rules: [
            { id: "stats", match: { textContains: "feedback", hasToolResult: false }, reply: [{ type: "tool_call", name: "mcp_app_feedback_stats", arguments: {} }] },
            { id: "answer", match: { hasToolResult: true }, reply: [{ type: "text", text: "I read the inbox counts with the feedback_stats tool. Open the inbox to see each message." }] },
          ],
        },
      },
    },
  },
  compatibilityDate: "2026-11-01",
})

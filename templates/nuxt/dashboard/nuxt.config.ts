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
    database: {
      // The URL comes from the environment, so only a Node build applies the migrations when it starts.
      migrateOnStart: process.env.NITRO_PRESET === "node-server",
    },
    env: {
      public: {
        appName: env({ default: "Dashboard" }),
      },
      server: {
        ai: {
          gatewayKey: env({ optional: true, secret: true, source: env.source("AI_GATEWAY_API_KEY"), description: "Real answers from the inbox assistant, through the Vercel AI Gateway. Without it, the AI emulator answers in dev." }),
        },
        feedbackWebhookUrl: env({ optional: true, source: env.source("FEEDBACK_WEBHOOK_URL"), description: "Posts each new feedback message to this URL, such as a Slack or Zapier webhook." }),
        feedbackWebhookSecret: env({ optional: true, secret: true, source: env.source("FEEDBACK_WEBHOOK_SECRET"), description: "Signs the feedback webhook in the x-hub-signature-256 header." }),
      },
    },
    observability: {
      service: "dashboard",
      posthog: { apiKey: env({ optional: true, secret: true, source: env.source("POSTHOG_API_KEY"), description: "Sends the app events to PostHog. Without it, events go to the server log." }) },
    },
    agent: {
      models: process.env.AI_GATEWAY_API_KEY ? {} : {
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

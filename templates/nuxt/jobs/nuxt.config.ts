import tailwindcss from "@tailwindcss/vite"
import { env } from "vite-hub/env"

export default defineNuxtConfig({
  modules: ["vite-hub/nuxt", "@ui-sdk/vue/nuxt"],
  css: ["~/assets/css/main.css"],
  components: [{ path: "~/components", pathPrefix: false, ignore: ["ui/**"] }],
  app: { head: { title: "Jobs", htmlAttrs: { lang: "en" } } },
  vite: { plugins: [tailwindcss()] },
  vitehub: {
    sandbox: { tasks: true },
    email: { driver: "resend", options: { apiKey: env({ secret: true, source: env.source("RESEND_API_KEY") }) } },
    env: {
      server: {
        digest: {
          to: env({ optional: true, description: "Where the nightly digest goes. Without it, the digest is saved but not sent.", source: env.source("DIGEST_TO") }),
          from: env({ default: "Jobs <jobs@example.com>", description: "The sender of the digest.", source: env.source("DIGEST_FROM") }),
        },
        resend: {
          key: env({ optional: true, secret: true, description: "Sends the digest through Resend. Without it, the digest is saved but not sent (dev keeps an outbox).", source: env.source("RESEND_API_KEY") }),
        },
        github: {
          token: env({ optional: true, secret: true, description: "Private repository archives and GitHub commit statuses. Public repositories clone without credentials.", source: env.source("VITEHUB_GITHUB_TOKEN") }),
          appId: env({ optional: true, description: "The same as a token, but through a GitHub App installation.", source: env.source("VITEHUB_GITHUB_APP_ID") }),
          privateKey: env({ optional: true, secret: true, description: "The GitHub App private key, together with the app id.", source: env.source("VITEHUB_GITHUB_PRIVATE_KEY") }),
          apiUrl: env({ optional: true, description: "GitHub Enterprise Server. Set it to the API URL, such as https://github.example.com/api/v3.", source: env.source("VITEHUB_GITHUB_BASE_URL") }),
        },
        sandbox: {
          vercelToken: env({ optional: true, secret: true, description: "The Sandbox on Vercel outside a Vercel deployment. A Vercel deployment uses OIDC.", source: env.source("VERCEL_TOKEN") }),
        },
        kv: {
          url: env({ optional: true, description: "Vercel only. The REST URL of the Upstash Redis store that keeps ViteHub's KV state on Vercel.", source: env.source("KV_REST_API_URL") }),
          token: env({ optional: true, secret: true, description: "The token for KV_REST_API_URL.", source: env.source("KV_REST_API_TOKEN") }),
        },
        schedule: {
          cronSecret: env({ optional: true, secret: true, description: "Vercel only, and required there. Vercel sends it with each cron call. Without it, the cron route answers 401 and the nightly review never runs.", source: env.source("CRON_SECRET") }),
        },
        realtime: {
          redisUrl: env({ optional: true, secret: true, description: "Realtime across server instances on Node or Vercel. One instance needs no key.", source: env.source("REDIS_URL") }),
        },
      },
    },
  },
  compatibilityDate: "2026-11-01",
})

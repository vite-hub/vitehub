import tailwindcss from "@tailwindcss/vite"
import { detectHost } from "vite-hub"
import { env } from "vite-hub/env"

const resend = {
  driver: "resend" as const,
  options: { apiKey: env({ secret: true, source: env.source("RESEND_API_KEY") }) },
}

export default defineNuxtConfig({
  modules: ["vite-hub/nuxt", "@ui-sdk/vue/nuxt"],
  css: ["~/assets/css/main.css"],
  components: [{ path: "~/components", pathPrefix: false, ignore: ["ui/**"] }],
  app: { head: { title: "Jobs", htmlAttrs: { lang: "en" } } },
  vite: { plugins: [tailwindcss()] },
  vitehub: {
    kv: detectHost() === "cloudflare" ? { driver: "upstash" } : true,
    sandboxTask: true,
    email: process.env.RESEND_API_KEY ? resend : { driver: "log" },
    env: {
      server: {
        admin: {
          token: env({ optional: true, secret: true, source: env.source("JOBS_ADMIN_TOKEN") }),
        },
        digest: {
          to: env({ optional: true, source: env.source("DIGEST_TO") }),
          from: env({ default: "Jobs <jobs@example.com>", source: env.source("DIGEST_FROM") }),
        },
        resend: {
          key: env({ optional: true, secret: true, source: env.source("RESEND_API_KEY") }),
        },
        github: {
          token: env({ optional: true, secret: true, source: env.source("VITEHUB_GITHUB_TOKEN") }),
          appId: env({ optional: true, source: env.source("VITEHUB_GITHUB_APP_ID") }),
          privateKey: env({ optional: true, secret: true, source: env.source("VITEHUB_GITHUB_PRIVATE_KEY") }),
          apiUrl: env({ optional: true, source: env.source("VITEHUB_GITHUB_BASE_URL") }),
        },
        sandbox: {
          vercelToken: env({ optional: true, secret: true, source: env.source("VERCEL_TOKEN") }),
        },
        realtime: {
          redisUrl: env({ optional: true, secret: true, source: env.source("REDIS_URL") }),
        },
        storage: {
          url: env({ optional: true, source: env.source("UPSTASH_REDIS_REST_URL") }),
          token: env({ optional: true, secret: true, source: env.source("UPSTASH_REDIS_REST_TOKEN") }),
        },
      },
    },
  },
  compatibilityDate: "2026-11-01",
})

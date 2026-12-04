import tailwindcss from "@tailwindcss/vite"
import { env } from "vite-hub/env"

import { rules } from "./emulator"

export default defineNuxtConfig({
  modules: ["vite-hub/nuxt", "@ui-sdk/vue/nuxt"],
  css: ["~/assets/css/main.css"],
  components: [{ path: "~/components", pathPrefix: false, ignore: ["ui/**"] }],
  app: { head: { title: "Agent", htmlAttrs: { lang: "en" } } },
  vite: { plugins: [tailwindcss()] },
  vitehub: {
    agent: {
      channels: { simulate: true },
      models: process.env.AI_GATEWAY_API_KEY ? {} : { emulate: { rules } },
    },
    blob: true,
    browser: process.env.NITRO_PRESET?.startsWith("cloudflare") ?? false,
    connections: { management: { actor: "./server/connections-actor.ts" } },
    database: process.env.NITRO_PRESET?.startsWith("cloudflare") ? true : {
      connection: {
        url: env({ default: "file:.vitehub/data/database/sqlite.db", source: env.source("TURSO_DATABASE_URL"), description: "Stores users and Connections in Turso. Without it, the app uses a SQLite file. Vercel needs it." }),
        authToken: env({ optional: true, secret: true, source: env.source("TURSO_AUTH_TOKEN"), description: "The token of the Turso database." }),
      },
    },
    kv: true,
    rateLimit: true,
    env: {
      server: {
        ai: {
          gatewayKey: env({ optional: true, secret: true, source: env.source("AI_GATEWAY_API_KEY"), description: "Real answers from every model in the picker, through one AI gateway. Without it, the AI emulator answers in dev." }),
        },
        owners: {
          slack: env({ optional: true, source: env.source("SLACK_OWNER_ID"), description: "Your Slack member ID. In Slack, the assistant answers only this person." }),
          discord: env({ optional: true, source: env.source("DISCORD_OWNER_ID"), description: "Your Discord user ID. In Discord, the assistant answers only this person." }),
        },
        browser: {
          hosts: env({ optional: true, source: env.source("READ_PAGE_HOSTS"), description: "Comma-separated hosts, such as example.com,vitehub.dev, whose pages the assistant can read. Each host matches exactly, and so does every redirect. Without it, the assistant reads no pages." }),
        },
        inbox: {
          secret: env({ optional: true, secret: true, source: env.source("INBOX_WEBHOOK_SECRET"), description: "Signs the inbox webhook. The assistant files each event it receives in notes/inbox.md." }),
        },
        google: {
          clientId: env({ optional: true, source: env.source("GOOGLE_CLIENT_ID"), description: "The Google Connection, so the assistant can search and read your Gmail." }),
          clientSecret: env({ optional: true, secret: true, source: env.source("GOOGLE_CLIENT_SECRET"), description: "The Google Connection, with the client id." }),
        },
        gmail: {
          clientId: env({ optional: true, source: env.source("GMAIL_CLIENT_ID"), description: "The labeller reads and labels your Gmail. Needs GMAIL_CLIENT_SECRET and GMAIL_REFRESH_TOKEN too." }),
          clientSecret: env({ optional: true, secret: true, source: env.source("GMAIL_CLIENT_SECRET"), description: "The labeller, with the Gmail client id." }),
          refreshToken: env({ optional: true, secret: true, source: env.source("GMAIL_REFRESH_TOKEN"), description: "The labeller. A refresh token of your mailbox with the gmail.modify scope." }),
          pubsubAudience: env({ optional: true, source: env.source("GMAIL_PUBSUB_AUDIENCE"), description: "Pub/Sub push starts the labeller when mail arrives. The audience of the push subscription." }),
          pubsubServiceAccount: env({ optional: true, source: env.source("GMAIL_PUBSUB_SERVICE_ACCOUNT"), description: "Pub/Sub push. The service account that signs push requests." }),
          pubsubSubscription: env({ optional: true, source: env.source("GMAIL_PUBSUB_SUBSCRIPTION"), description: "Pub/Sub push. The full subscription name." }),
          pubsubTopic: env({ optional: true, source: env.source("GMAIL_PUBSUB_TOPIC"), description: "Pub/Sub push. The topic that vitehub channels sync watches." }),
        },
        connections: {
          key: env({ optional: true, secret: true, source: env.source("VITEHUB_CONNECTIONS_KEY"), description: "Encrypts the saved Google grant. Create one with openssl rand -base64 32." }),
        },
      },
    },
  },
  compatibilityDate: "2026-11-01",
})

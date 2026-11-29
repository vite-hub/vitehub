import { defineEventHandler } from "h3"
import { inspectServerEnv } from "vite-hub/env"
import { kv } from "vite-hub/kv"

import type { SandboxResult } from "#shared/jobs"

import { isAdmin } from "../utils/admin"

const unlocks: Record<string, string> = {
  JOBS_ADMIN_TOKEN: "Opens the dashboard outside dev. Without it, a deployed app answers 401 to every request.",
  VITEHUB_GITHUB_TOKEN: "Private repository archives and GitHub commit statuses. Public repositories clone without credentials.",
  VITEHUB_GITHUB_APP_ID: "The same as a token, but through a GitHub App installation.",
  VITEHUB_GITHUB_PRIVATE_KEY: "The GitHub App private key, together with the app id.",
  VITEHUB_GITHUB_BASE_URL: "GitHub Enterprise Server. Set it to the API URL, such as https://github.example.com/api/v3.",
  DIGEST_TO: "Where the nightly digest goes. Without it, the digest is saved but not sent.",
  DIGEST_FROM: "The sender of the digest.",
  RESEND_API_KEY: "Real email through Resend. Set it at build time. Without it, each digest is printed to the server log (dev keeps an outbox).",
  VERCEL_TOKEN: "The Sandbox on Vercel outside a Vercel deployment. A Vercel deployment uses OIDC.",
  REDIS_URL: "Realtime across server instances on Node or Vercel. One instance needs no key.",
  UPSTASH_REDIS_REST_URL: "Jobs state storage on Cloudflare. Required with the REST token.",
  UPSTASH_REDIS_REST_TOKEN: "The Upstash REST token for Cloudflare Jobs state.",
}

export default defineEventHandler(async (event) => {
  const { entries } = await inspectServerEnv(event)
  const keys = entries
    .map(entry => ({ name: entry.names?.at(-1) ?? entry.path ?? "", set: entry.status === "available" || entry.status === "defaulted" }))
    .filter(key => key.name in unlocks)
    .map(key => ({ ...key, unlocks: unlocks[key.name] }))
  const [, sandbox] = await kv.get<SandboxResult & { at: string }>("sandbox:last")
  return { admin: await isAdmin(event), dev: import.meta.dev, keys, sandbox: sandbox ?? undefined }
})

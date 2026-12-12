import type { FeatureId } from "@vite-hub/internal/features";

import type { HostConfigs } from "../utils/host-config";

const envImport = "import { env } from 'vite-hub/env'";

const libsqlConnection = `{
  connection: {
    url: env({
      source: env.source('TURSO_DATABASE_URL'),
    }),
    authToken: env({
      secret: true,
      source: env.source('TURSO_AUTH_TOKEN'),
    }),
  },
}`;

export const hostConfigs: Partial<Record<FeatureId, HostConfigs>> = {
  database: {
    cloudflare: { options: { database: { comment: "On Cloudflare, tables are saved in D1", value: "true" } } },
    deno: { imports: [envImport], options: { database: { comment: "On Deno, tables are saved in hosted libSQL", value: libsqlConnection } } },
    netlify: { imports: [envImport], options: { database: { comment: "On Netlify, tables are saved in hosted libSQL", value: libsqlConnection } } },
    node: { options: { database: { comment: "On Node, tables are saved in local SQLite", value: "true" } } },
    vercel: { imports: [envImport], options: { database: { comment: "On Vercel, tables are saved in hosted libSQL", value: libsqlConnection } } },
  },
  rateLimit: {
    cloudflare: { options: { rateLimit: { comment: "On Cloudflare, a binding keeps counts", value: "true" } } },
    node: { options: { rateLimit: { comment: "On Node, counts stay in memory. Turn on shared KV to share them.", value: "true" } } },
    vercel: { options: { rateLimit: { comment: "On Vercel, counts stay in Upstash Redis through KV", value: "true" } } },
  },
  sandbox: {
    netlify: { options: { sandbox: { comment: "Run remotely with Vercel credentials", value: "{ tasks: { driver: 'vercel' } }" } } },
    node: { options: { sandbox: { comment: "Each run starts a Docker container", value: "{ tasks: true }" } } },
    cloudflare: { options: { sandbox: { comment: "Each run starts a Cloudflare Sandbox", value: "{ tasks: true }" } } },
    vercel: { options: { sandbox: { comment: "Each run starts a Vercel Sandbox", value: "{ tasks: true }" } } },
  },
  schedule: {
    cloudflare: { options: { schedule: { comment: "Cron Triggers start each schedule", value: "true" } }, remove: ["kv"] },
    deno: { options: { schedule: { comment: "Deno.cron starts each schedule", value: "true" } }, remove: ["kv"] },
    netlify: { options: { schedule: { comment: "A scheduled function starts each schedule", value: "true" } }, remove: ["kv"] },
    node: { options: { schedule: { comment: "Checks for due schedules every minute", value: "true" } } },
    vercel: { options: { schedule: { comment: "Vercel Cron starts each schedule", value: "true" } }, remove: ["kv"] },
  },
};

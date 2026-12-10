import { defineEnv, env } from "@vite-hub/env"

export default defineEnv({
  prefix: false,
  server: {
    accessToken: env({ secret: true, source: env.source("ACCESS_TOKEN") }),
    blueskyHandle: env({ optional: true, source: env.source("BLUESKY_HANDLE") }),
    firehoseEnabled: env.boolean({ default: true, source: env.source("FIREHOSE_ENABLED") }),
    maxDetectsPerHour: env.number({ default: 60, source: env.source("MAX_DETECTS_PER_HOUR") }),
  },
})

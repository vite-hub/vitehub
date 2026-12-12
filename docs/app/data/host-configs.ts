import type { FeatureId } from "@vite-hub/internal/features";

import type { HostConfigs } from "../utils/host-config";

export const hostConfigs: Partial<Record<FeatureId, HostConfigs>> = {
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
};

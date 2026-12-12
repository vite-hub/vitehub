import type { FeatureId } from "@vite-hub/internal/features";

import type { HostConfigs } from "../utils/host-config";

export const hostConfigs: Partial<Record<FeatureId, HostConfigs>> = {
  rateLimit: {
    cloudflare: { options: { rateLimit: { comment: "On Cloudflare, a binding keeps counts", value: "true" } } },
    node: { options: { rateLimit: { comment: "On Node, counts stay in memory. Turn on shared KV to share them.", value: "true" } } },
    vercel: { options: { rateLimit: { comment: "On Vercel, counts stay in Upstash Redis through KV", value: "true" } } },
  },
};

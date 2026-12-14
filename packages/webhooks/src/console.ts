import type { ViteHubConsoleWebhooksSection } from "@vite-hub/internal/console"

/**
 * Console section for the webhooks of `server/webhooks/` and the member endpoints: each endpoint, the pending debounce
 * timers, and the delivery log, with Send test, Send now, Cancel, Redeliver, and Disable or Enable for a member
 * endpoint. It calls the `webhooks.*` operations with the Console user.
 */
export const webhooksConsoleSection: ViteHubConsoleWebhooksSection = {
  description: "See, test, flush, and redeliver the webhooks that the app sends.",
  icon: "i-vitehub-webhooks",
  id: "webhooks",
  label: "Webhooks",
  view: {
    kind: "webhooks",
    notice: "Application lists the destinations defined in code, their triggers and deliveries. The Console shows the host and variable names and hides URL paths and secrets. Admins can disable member endpoints. Only the owner can redeliver to one. When the app enables personal subscriptions, users can manage their own from Personal or the Console MCP.",
  },
}

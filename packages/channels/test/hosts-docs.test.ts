import { it } from "vitest"

import { expectDocsMatrix } from "../../internal/test-utils/conformance.ts"
import { blueskyCapabilities, discordCapabilities, slackCapabilities, stripeCapabilities, teamsCapabilities, telegramCapabilities, webhookCapabilities } from "../src/capabilities.ts"

it("matches the capabilities table of the platforms page to the adapters", async () => {
  await expectDocsMatrix(new URL("../../../docs/content/docs/channels/hosts.md", import.meta.url), {
    Bluesky: blueskyCapabilities,
    Discord: discordCapabilities,
    Slack: slackCapabilities,
    Stripe: stripeCapabilities,
    Teams: teamsCapabilities,
    Telegram: telegramCapabilities,
    Webhook: webhookCapabilities,
  })
})

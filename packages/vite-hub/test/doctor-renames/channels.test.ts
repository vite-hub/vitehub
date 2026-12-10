import { describe, expect, it, vi } from "vitest"
import { runRuleFixture } from "vite-doctor/testkit"

import { noRemovedApis } from "../../src/doctor/rules/integrations.ts"
import { doctorTestTimeout, lines } from "../doctor-helpers.ts"

vi.setConfig({ testTimeout: doctorTestTimeout })

describe("vitehub/no-removed-apis: channels", () => {
  it("reports the adapters that left the Agent channels entry", async () => {
    const files = {
      "server/channels/payments.ts": lines(
        "import { stripe, type StripeEvent } from \"@vite-hub/agent/channels\"",
        "import { slack } from \"@vite-hub/agent/channels\"",
        "export default [stripe, slack]",
      ),
    }
    const result = await runRuleFixture({ rule: noRemovedApis, framework: "vite", files })
    const text = JSON.stringify(result.diagnostics)
    expect(text).toContain("`stripe()` no longer exists in `vite-hub/agent/channels`")
    expect(text).toContain("`StripeEvent` no longer exists in `vite-hub/agent/channels`")
    expect(text).toContain("vite-hub/channels/adapters")
    expect(text).toContain("`slack()` no longer exists in `vite-hub/agent/channels`")
  })

  it("reports the chat adapters and their option types that left the Agent channels entry", async () => {
    const files = {
      "server/channels/chat.ts": lines(
        "import { discord, teams, telegram, type TeamsAdapterOptions, type TelegramChannelOptions } from \"vite-hub/agent/channels\"",
        "export const options: [TeamsAdapterOptions?, TelegramChannelOptions?] = []",
        "export default [discord(), teams(), telegram()]",
      ),
    }
    const result = await runRuleFixture({ rule: noRemovedApis, framework: "vite", files })
    const text = JSON.stringify(result.diagnostics)
    for (const name of ["`discord()`", "`teams()`", "`telegram()`", "`TeamsAdapterOptions`", "`TelegramChannelOptions`"]) {
      expect(text).toContain(`${name} no longer exists in \`vite-hub/agent/channels\``)
    }
    expect(text).toContain("vite-hub/channels/adapters")
  })

  it("reports the Agent helpers that left the Channels adapters entry", async () => {
    const files = {
      "server/agents/support.ts": lines(
        "import { github, githubPullRequestTrigger, webChat, type AgentChannelOptions } from \"vite-hub/channels/adapters\"",
        "import { defineChannelTrigger, gmailClient } from \"@vite-hub/channels/adapters\"",
        "export const options: AgentChannelOptions | undefined = undefined",
        "export default [github(), githubPullRequestTrigger, webChat(), defineChannelTrigger, gmailClient]",
      ),
    }
    const text = JSON.stringify((await runRuleFixture({ rule: noRemovedApis, framework: "vite", files })).diagnostics)
    for (const name of ["`githubPullRequestTrigger()`", "`webChat()`", "`AgentChannelOptions`", "`gmailClient()`"]) {
      expect(text).toContain(`${name} no longer exists in \`vite-hub/channels/adapters\``)
    }
    expect(text).toContain("Import `webChat` from `vite-hub/agent/channels`.")
    expect(text).toContain("Import `defineChannelTrigger` from `vite-hub/channels`.")
    expect(text).not.toContain("`github()` no longer exists")
  })

  it("ignores an app function that shares a name with a removed adapter export", async () => {
    const files = {
      "server/utils/webhook.ts": "export const webhook = () => 1",
      "server/api/hook.ts": "export default () => webhook()",
    }
    const result = await runRuleFixture({ rule: noRemovedApis, framework: "nuxt", files })
    expect(JSON.stringify(result.diagnostics)).not.toContain("webhook()")
  })

  it("reports the webhook ackTimeoutMs option and a number ackTimeout", async () => {
    const files = {
      "server/channels/hooks.ts": lines(
        "import { defineChannel } from \"vite-hub/channels\"",
        "import { webhook } from \"vite-hub/channels/adapters\"",
        "export const a = defineChannel({ adapter: webhook({ secret: \"s\", ackTimeoutMs: 2000 }) })",
        "export const b = defineChannel({ adapter: webhook({ secret: \"s\", ackTimeout: 5000 }) })",
      ),
    }
    const text = JSON.stringify((await runRuleFixture({ rule: noRemovedApis, framework: "vite", files })).diagnostics)
    expect(text).toContain("`webhook()` no longer reads `ackTimeoutMs`")
    expect(text).toContain("Rename `ackTimeoutMs` to `ackTimeout`")
    expect(text).toContain("`webhook()` no longer takes the number 5000")
  })

  it("reports a message handle result used as a value", async () => {
    const files = {
      "server/api/status.ts": lines(
        "import { useChannel } from \"vite-hub/channels/server\"",
        "export default async (id: string) => {",
        "  const slack = useChannel(\"slack\")",
        "  const edited = await slack.message(id, { recipient: \"slack:C1\" }).update(\"Done\")",
        "  const [error] = await slack.message(id, { recipient: \"slack:C1\" }).delete()",
        "  return [edited, error]",
        "}",
      ),
    }
    const text = JSON.stringify((await runRuleFixture({ rule: noRemovedApis, framework: "vite", files })).diagnostics)
    expect(text).toContain("returns `[error, data]`")
    expect(text).toContain("update()")
    expect(text).not.toContain("delete()")
  })

  it("reports the webhook queue exports and error codes that moved from Agent to Channels", async () => {
    const files = {
      "server/plugins/shutdown.ts": lines(
        "import { drainDeferredWebhookAdmissions, webhookQueueShutdown, type DrainDeferredWebhookAdmissionsResult } from \"vite-hub/agent/server\"",
        "export const drain = async (): Promise<DrainDeferredWebhookAdmissionsResult> => await drainDeferredWebhookAdmissions()",
        "export const stop = webhookQueueShutdown",
        "export const stopped = (error: { code: string }) => error.code === \"AGENT_R0594\" || error.code === \"AGENT_R0593\"",
      ),
    }
    const text = JSON.stringify((await runRuleFixture({ rule: noRemovedApis, framework: "vite", files })).diagnostics)
    expect(text).toContain("Import `drainDeferredWebhookAdmissions` from `vite-hub/channels/server`.")
    expect(text).toContain("Import `webhookQueueShutdown` from `vite-hub/channels/server`.")
    expect(text).toContain("DrainDeferredWebhookAdmissionsResult")
    expect(text).toContain("CHANNEL_WEBHOOK_QUEUE_STOPPED")
    expect(text).toContain("CHANNEL_WEBHOOK_QUEUE_DELIVERY_INVALID")
  })

  it("reports the Channel Env readers and Telegram sync codes that moved from Agent to Channels", async () => {
    const files = {
      "server/utils/telegram.ts": lines(
        "import { channelEnv, channelEnvValue } from \"vite-hub/agent/channels\"",
        "export const env = [channelEnv, channelEnvValue]",
        "export const port = (error: { code: string }) => error.code === \"AGENT_R0590\"",
      ),
    }
    const text = JSON.stringify((await runRuleFixture({ rule: noRemovedApis, framework: "vite", files })).diagnostics)
    expect(text).toContain("Import `channelEnv` from `vite-hub/channels/server`.")
    expect(text).toContain("Import `channelEnvValue` from `vite-hub/channels/server`.")
    expect(text).toContain("CHANNEL_TELEGRAM_WEBHOOK_URL_INVALID")
  })

  it("reports the chat send types and connector codes that moved from Agent to Channels", async () => {
    const files = {
      "server/utils/chat.ts": lines(
        "import type { ChatSendOptions, ChatMention } from \"vite-hub/agent/channels\"",
        "export type Send = [ChatSendOptions, ChatMention]",
        "export const missing = (error: { code: string }) => error.code === \"AGENT_CONNECTOR_RECIPIENT_MISSING\"",
      ),
    }
    const text = JSON.stringify((await runRuleFixture({ rule: noRemovedApis, framework: "vite", files })).diagnostics)
    expect(text).toContain("`ChatSendOptions` no longer exists in `vite-hub/agent/channels`")
    expect(text).toContain("`ChatMention` no longer exists in `vite-hub/agent/channels`")
    expect(text).toContain("CHANNEL_CHAT_RECIPIENT_MISSING")
  })

  it("reports the Gmail adapter, its types, and its codes that moved from Agent to Channels", async () => {
    const files = {
      "server/channels/inbox.ts": lines(
        "import { gmail, gmailLabelPalette, type GmailMessage } from \"vite-hub/agent/channels\"",
        "export const inbox = gmail({ labels: { Work: { color: { backgroundColor: gmailLabelPalette[0], textColor: \"#ffffff\" } } } })",
        "export type Message = GmailMessage",
        "export const revoked = (error: { code: string }) => error.code === \"AGENT_GMAIL_OAUTH_REFRESH_FAILED\" || error.code === \"AGENT_R0937\"",
      ),
    }
    const text = JSON.stringify((await runRuleFixture({ rule: noRemovedApis, framework: "vite", files })).diagnostics)
    expect(text).toContain("`gmail()` no longer exists in `vite-hub/agent/channels`")
    expect(text).toContain("Import `gmailLabelPalette` from `vite-hub/channels/adapters`.")
    expect(text).toContain("`GmailMessage` no longer exists in `vite-hub/agent/channels`")
    expect(text).toContain("CHANNEL_GMAIL_OAUTH_REFRESH_FAILED")
    expect(text).toContain("CHANNEL_GMAIL_CREDENTIALS_MISSING")
  })

  it("reports the forge adapters, their option types, and their sync codes that moved from Agent to Channels", async () => {
    const files = {
      "server/channels/review.ts": lines(
        "import { forgejo, github, gitlab, type GitHubChannelOptions } from \"vite-hub/agent/channels\"",
        "export const review = github({ pullRequest: true })",
        "export const channels = [gitlab(), forgejo()]",
        "export type Options = GitHubChannelOptions",
        "export const denied = (error: { code: string }) => error.code === \"AGENT_R0994\"",
      ),
    }
    const text = JSON.stringify((await runRuleFixture({ rule: noRemovedApis, framework: "vite", files })).diagnostics)
    expect(text).toContain("`github()` no longer exists in `vite-hub/agent/channels`")
    expect(text).toContain("Import `gitlab` from `vite-hub/channels/adapters`.")
    expect(text).toContain("`GitHubChannelOptions` no longer exists in `vite-hub/agent/channels`")
    expect(text).toContain("CHANNEL_FORGE_SYNC_PERMISSION_MISSING")
  })

  it("does not report the error code still used for Agent webhook delivery options", async () => {
    const files = {
      "server/api/hook.ts": "export const invalidOptions = (error: { code: string }) => error.code === \"AGENT_R0776\"",
    }
    const result = await runRuleFixture({ rule: noRemovedApis, framework: "vite", files })
    expect(result.diagnostics).toEqual([])
  })
})

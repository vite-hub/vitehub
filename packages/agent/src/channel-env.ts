import { readBuiltInEnv } from "./internal/builtin-env.ts"

import { forgeEnv, type ForgeEnv } from "@vite-hub/internal/forge"

import type { BuiltInEnvContext, BuiltInEnvField } from "./internal/builtin-env.ts"
import type { AgentCallbackContext, AgentRuntimeConfig } from "./types.ts"

/** One Server Env value that a built-in Channel reads when its options omit the value. */
export type ChannelEnvField = BuiltInEnvField

/**
 * Server Env declared by built-in Channels, keyed by Channel factory name and then by
 * the `env.server.<channel>.<field>` path.
 *
 * To add Env for a built-in Channel, add its factory name here and read each value with
 * `channelEnvValue()`. ViteHub then finds the factory in Agent files, declares the values
 * in Server Env, shows them in the Console, and adds required secrets to Wrangler.
 */
export type BuiltInChannelEnv = {
  discord: Record<"applicationId" | "botToken" | "publicKey", ChannelEnvField>
  github: ForgeEnv["github"]
  gitlab: ForgeEnv["gitlab"]
  forgejo: ForgeEnv["forgejo"]
  gmail: Record<"clientId" | "clientSecret" | "pubsubAudience" | "pubsubServiceAccount" | "pubsubSubscription" | "pubsubTopic" | "refreshToken", ChannelEnvField>
  slack: Record<"botToken" | "signingSecret", ChannelEnvField>
  teams: Record<"apiUrl" | "appId" | "appPassword" | "appTenantId", ChannelEnvField>
  telegram: Record<"apiBaseUrl" | "botToken" | "webhookSecret", ChannelEnvField>
}

export const builtInChannelEnv: BuiltInChannelEnv = {
  discord: {
    applicationId: { names: ["DISCORD_APPLICATION_ID"], requiredUnless: ["adapter"], description: "Discord application ID of the bot." },
    botToken: { names: ["DISCORD_BOT_TOKEN"], requiredUnless: ["adapter"], secret: true, description: "Discord bot token that reads and sends messages as the bot." },
    publicKey: { names: ["DISCORD_PUBLIC_KEY"], secret: true, description: "Discord public key that checks the signature of each interaction request. Gateway mentions and sends do not need it; without it the Channel rejects every interaction request." },
  },
  github: forgeEnv.github,
  gitlab: forgeEnv.gitlab,
  forgejo: forgeEnv.forgejo,
  gmail: {
    clientId: { names: ["GMAIL_CLIENT_ID"], description: "Google OAuth client ID that reads the mailbox of the Gmail Channel." },
    clientSecret: { names: ["GMAIL_CLIENT_SECRET"], secret: true, description: "Google OAuth client secret of the Gmail Channel." },
    pubsubAudience: { names: ["GMAIL_PUBSUB_AUDIENCE"], description: "Audience of the Pub/Sub push subscription that starts the Gmail Channel." },
    pubsubServiceAccount: { names: ["GMAIL_PUBSUB_SERVICE_ACCOUNT"], description: "Service account that signs the Pub/Sub push requests of Gmail." },
    pubsubSubscription: { names: ["GMAIL_PUBSUB_SUBSCRIPTION"], description: "Full name of the Pub/Sub subscription that pushes Gmail changes." },
    pubsubTopic: { names: ["GMAIL_PUBSUB_TOPIC"], description: "Pub/Sub topic that the Gmail watch of vitehub channels sync publishes to." },
    refreshToken: { names: ["GMAIL_REFRESH_TOKEN"], secret: true, description: "Refresh token of the mailbox with the gmail.modify scope." },
  },
  slack: {
    botToken: { names: ["SLACK_BOT_TOKEN"], secret: true, canonical: false, description: "Slack bot token that posts replies as the Slack app." },
    signingSecret: { names: ["SLACK_SIGNING_SECRET"], secret: true, canonical: false, description: "Slack signing secret that checks the signature of each Slack request." },
  },
  teams: {
    apiUrl: { names: ["TEAMS_API_URL"], description: "Teams API URL that pins a gateway or an emulator." },
    appId: { names: ["TEAMS_APP_ID"], requiredUnless: ["adapter"], description: "Microsoft app ID of the Teams bot." },
    appPassword: { names: ["TEAMS_APP_PASSWORD"], requiredUnless: ["adapter"], secret: true, description: "Microsoft app password that signs in the Teams bot." },
    appTenantId: { names: ["TEAMS_APP_TENANT_ID"], requiredUnless: ["adapter"], description: "Microsoft Entra tenant ID of the Teams bot." },
  },
  telegram: {
    apiBaseUrl: { names: ["TELEGRAM_API_BASE_URL"], description: "Telegram Bot API URL that pins a gateway or an emulator." },
    botToken: { names: ["TELEGRAM_BOT_TOKEN"], requiredUnless: ["adapter", "botToken"], secret: true, description: "Telegram bot token from BotFather that reads and sends messages as the bot." },
    webhookSecret: { names: ["TELEGRAM_WEBHOOK_SECRET_TOKEN"], secret: true, description: "Secret token that checks each Telegram webhook request." },
  },
}

const channelEnvFields: Readonly<Record<string, Readonly<Record<string, ChannelEnvField>>>> = builtInChannelEnv

async function readChannelEnv(
  channel: string,
  fields: readonly string[],
  context: BuiltInEnvContext,
): Promise<Partial<Record<string, unknown>>> {
  return await readBuiltInEnv(channel, channelEnvFields[channel] ?? {}, fields, context)
}

/**
 * Read every field of `env.server.<channel>`. A field that Server Env declares is read only
 * from Server Env, including provider-backed values. A field that it does not declare, for
 * example without hubEnv(), is read from its host variable names.
 * Explicit Channel options take precedence; callers read Env only when an option is omitted.
 */
export async function channelEnv<TChannel extends keyof BuiltInChannelEnv>(
  channel: TChannel,
  context: BuiltInEnvContext,
): Promise<Partial<Record<keyof BuiltInChannelEnv[TChannel] & string, unknown>>> {
  return await readChannelEnv(channel, Object.keys(builtInChannelEnv[channel]), context)
}

/** Read one field of `env.server.<channel>` with the rules of `channelEnv()`. */
export async function channelEnvValue<
  TChannel extends keyof BuiltInChannelEnv,
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
>(
  channel: TChannel,
  field: keyof BuiltInChannelEnv[TChannel] & string,
  context: AgentCallbackContext<TRuntimeConfig> | BuiltInEnvContext,
): Promise<unknown> {
  return (await readChannelEnv(channel, [field], context))[field]
}

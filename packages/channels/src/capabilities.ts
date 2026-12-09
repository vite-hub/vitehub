import { defineDriverCapabilities } from "@vite-hub/runtime/capabilities"

/**
 * What the adapter of a Channel can do. Read it with `await useChannel(name).loadCapabilities()` before an operation that
 * some platforms lack. A call that needs a `false` flag returns `CHANNEL_OPERATION_UNSUPPORTED` with the reason.
 *
 * - `send`: `send(message, options)` posts a message.
 * - `pull`: `pull()` reads the events that the platform kept since a cursor.
 * - `firehose`: `firehose()` reads the platform's live event stream and keeps its cursor.
 * - `thread`: `send(message, { thread })` keeps every send with one key under one root message.
 * - `update`: `message(id).update(message)` edits a sent message.
 * - `delete`: `message(id).delete()` removes a sent message.
 * - `react`: `message(id).react(emoji)` adds a reaction to a message.
 */
export type ChannelCapabilities = Readonly<{
  send: boolean
  pull: boolean
  firehose: boolean
  thread: boolean
  update: boolean
  delete: boolean
  react: boolean
}>

const noPull = "The platform pushes events to a webhook and keeps no list to pull from."
const noFirehose = "The platform pushes events to a webhook and has no public event stream."
const noThreadKey = "The platform has no channel root message to group replies under. Send to the thread or chat ID that the bot received a message in."
const receiveOnly = "The adapter only receives webhooks. Send through a chat adapter, such as `slack()`, or a custom adapter with `send`."

export const slackCapabilities: ChannelCapabilities = defineDriverCapabilities("slack", {
  send: true,
  pull: false,
  firehose: false,
  thread: true,
  update: true,
  delete: true,
  react: true,
}, {
  pull: noPull,
  firehose: noFirehose,
})

export const teamsCapabilities: ChannelCapabilities = defineDriverCapabilities("teams", {
  send: true,
  pull: false,
  firehose: false,
  thread: true,
  update: true,
  delete: true,
  react: true,
}, {
  pull: noPull,
  firehose: noFirehose,
})

export const discordCapabilities: ChannelCapabilities = defineDriverCapabilities("discord", {
  send: true,
  pull: false,
  firehose: false,
  thread: false,
  update: true,
  delete: true,
  react: true,
}, {
  pull: noPull,
  firehose: noFirehose,
  thread: noThreadKey,
})

export const telegramCapabilities: ChannelCapabilities = defineDriverCapabilities("telegram", {
  send: true,
  pull: false,
  firehose: false,
  thread: false,
  update: true,
  delete: true,
  react: true,
}, {
  pull: noPull,
  firehose: noFirehose,
  thread: noThreadKey,
})

export const blueskyCapabilities: ChannelCapabilities = defineDriverCapabilities("bluesky", {
  send: true,
  pull: true,
  firehose: true,
  thread: false,
  update: false,
  delete: false,
  react: false,
}, {
  thread: "Bluesky has no channels. Reply to a post with `send({ text, reply })`.",
  update: "Bluesky posts cannot be edited.",
  delete: "The bluesky() adapter does not delete posts yet.",
  react: "Bluesky has likes, not reactions, and the bluesky() adapter does not like posts yet.",
})

export const githubCapabilities: ChannelCapabilities = defineDriverCapabilities("github", {
  send: false,
  pull: false,
  firehose: false,
  thread: false,
  update: false,
  delete: false,
  react: false,
}, {
  send: "The github() adapter starts Agent runs from GitHub webhooks. Agent effects write its comments and statuses.",
  pull: "GitHub pushes events to a webhook.",
  firehose: noFirehose,
  thread: "The github() adapter does not send messages.",
  update: "The github() adapter does not send messages.",
  delete: "The github() adapter does not send messages.",
  react: "Agent effects add GitHub reactions, not the github() adapter.",
})

export const gitlabCapabilities: ChannelCapabilities = defineDriverCapabilities("gitlab", {
  send: false,
  pull: false,
  firehose: false,
  thread: false,
  update: false,
  delete: false,
  react: false,
}, {
  send: "The gitlab() adapter starts Agent runs from GitLab webhooks. Agent effects write its comments and statuses.",
  pull: "GitLab pushes events to a webhook.",
  firehose: noFirehose,
  thread: "The gitlab() adapter does not send messages.",
  update: "The gitlab() adapter does not send messages.",
  delete: "The gitlab() adapter does not send messages.",
  react: "Agent effects add GitLab reactions, not the gitlab() adapter.",
})

export const forgejoCapabilities: ChannelCapabilities = defineDriverCapabilities("forgejo", {
  send: false,
  pull: false,
  firehose: false,
  thread: false,
  update: false,
  delete: false,
  react: false,
}, {
  send: "The forgejo() adapter starts Agent runs from Forgejo webhooks. Agent effects write its comments and statuses.",
  pull: "Forgejo pushes events to a webhook.",
  firehose: noFirehose,
  thread: "The forgejo() adapter does not send messages.",
  update: "The forgejo() adapter does not send messages.",
  delete: "The forgejo() adapter does not send messages.",
  react: "Agent effects add Forgejo reactions, not the forgejo() adapter.",
})

export const gmailCapabilities: ChannelCapabilities = defineDriverCapabilities("gmail", {
  send: false,
  pull: false,
  firehose: false,
  thread: false,
  update: false,
  delete: false,
  react: false,
}, {
  send: "The gmail() adapter reads a mailbox and does not send email. Send email with `vite-hub/email`.",
  pull: "The gmail() adapter reads new mail with `pollGmailChannel()` from `vite-hub/agent/channels`.",
  firehose: noFirehose,
  thread: "The gmail() adapter does not send email.",
  update: "Sent email cannot be edited.",
  delete: "The gmail() adapter changes messages through the Agent message methods, such as `trash`.",
  react: "Gmail has no reactions.",
})

export const webhookCapabilities: ChannelCapabilities = defineDriverCapabilities("webhook", {
  send: false,
  pull: false,
  firehose: false,
  thread: false,
  update: false,
  delete: false,
  react: false,
}, {
  send: receiveOnly,
  pull: noPull,
  firehose: noFirehose,
  thread: receiveOnly,
  update: receiveOnly,
  delete: receiveOnly,
  react: receiveOnly,
})

export const stripeCapabilities: ChannelCapabilities = defineDriverCapabilities("stripe", {
  send: false,
  pull: false,
  firehose: false,
  thread: false,
  update: false,
  delete: false,
  react: false,
}, {
  send: receiveOnly,
  pull: "The stripe() adapter receives webhooks. Read missed events with the Stripe events API.",
  firehose: noFirehose,
  thread: receiveOnly,
  update: receiveOnly,
  delete: receiveOnly,
  react: receiveOnly,
})

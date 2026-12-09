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

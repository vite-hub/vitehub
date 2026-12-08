import type { RenameRow } from "./types.ts"

export const channelsRenames: readonly RenameRow[] = [
  { kind: "removed-export", module: "agent/channels", name: "bluesky", fix: "Import `bluesky` from `vite-hub/channels/adapters`.", importOnly: true },
  { kind: "removed-export", module: "agent/channels", name: "stripe", fix: "Import `stripe` from `vite-hub/channels/adapters`.", importOnly: true },
  { kind: "removed-export", module: "agent/channels", name: "webhook", fix: "Import `webhook` from `vite-hub/channels/adapters`.", importOnly: true },
  { kind: "renamed-option", module: "channels/adapters", call: "webhook", from: "ackTimeoutMs", to: "ackTimeout" },
  { kind: "number-duration", module: "channels/adapters", call: "webhook", argument: 0, option: "ackTimeout", unit: "ms" },
  { kind: "tuple-result", module: "channels", use: "createChannel", receiver: "message()", methods: ["delete", "react", "update"] },
  { kind: "tuple-result", module: "channels", use: "useChannel", receiver: "message()", methods: ["delete", "react", "update"] },
  { kind: "tuple-result", module: "channels/server", use: "useChannel", receiver: "message()", methods: ["delete", "react", "update"] },
  { kind: "removed-export", module: "agent/channels", name: "ignored", fix: "Import `ignored` from `vite-hub/channels`.", importOnly: true },
  { kind: "removed-export", module: "agent/channels", name: "rejected", fix: "Import `rejected` from `vite-hub/channels`.", importOnly: true },
  { kind: "removed-export", module: "agent/channels", name: "retryLater", fix: "Import `retryLater` from `vite-hub/channels`.", importOnly: true },
  ...[
    "BlueskyAdapterOptions",
    "BlueskyChannelAdapter",
    "BlueskyImage",
    "BlueskyInbound",
    "BlueskyLinkCard",
    "BlueskyMention",
    "BlueskyMessage",
    "BlueskyPost",
    "BlueskyReplyRefs",
    "BlueskySelfLabel",
    "StripeAdapterOptions",
    "StripeEvent",
  ].map((name): RenameRow => ({ kind: "removed-export", module: "agent/channels", name, fix: "Import the type from `vite-hub/channels/adapters`.", importOnly: true })),
]

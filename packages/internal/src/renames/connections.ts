import type { RenameRow } from "./types.ts"

export const connectionsRenames: readonly RenameRow[] = [
  { kind: "renamed-option", module: "connections", call: "apiKey", from: "requests.rate.intervalMs", to: "requests.rate.interval" },
  { kind: "renamed-option", module: "connections", call: "apiKey", from: "requests.rate.perMs", to: "requests.rate.per" },
  { kind: "renamed-option", module: "connections", call: "apiKey", from: "requests.retry.delayMs", to: "requests.retry.delay" },
  { kind: "renamed-option", module: "connections", call: "apiKey", from: "requests.retry.on429.minDelayMs", to: "requests.retry.on429.minDelay" },
  { kind: "renamed-option", module: "connections", call: "apiKey", from: "requests.timeoutMs", to: "requests.timeout" },
  { kind: "renamed-option", module: "connections/bluesky", call: "bluesky", from: "requests.rate.intervalMs", to: "requests.rate.interval" },
  { kind: "renamed-option", module: "connections/bluesky", call: "bluesky", from: "requests.rate.perMs", to: "requests.rate.per" },
  { kind: "renamed-option", module: "connections/bluesky", call: "bluesky", from: "requests.retry.delayMs", to: "requests.retry.delay" },
  { kind: "renamed-option", module: "connections/bluesky", call: "bluesky", from: "requests.retry.on429.minDelayMs", to: "requests.retry.on429.minDelay" },
  { kind: "renamed-option", module: "connections/bluesky", call: "bluesky", from: "requests.timeoutMs", to: "requests.timeout" },
  { kind: "renamed-option", module: "connections/vite", call: "hubConnections", from: "activityRetention.maxAgeMs", to: "activityRetention.maxAge" },
  { kind: "tuple-result", module: "connections", use: "useConnection", receiver: "", methods: ["status"] },
]

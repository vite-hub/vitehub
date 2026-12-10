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
  { kind: "note", module: "connections", was: "`ConnectionInspection.connectedAt` is an ISO string", now: "`ConnectionInspection.connectedAt` is a `Date`. Over JSON it is still an ISO string." },
  { kind: "note", module: "connections", was: "`ConnectionInspection.refreshedAt` is an ISO string", now: "`ConnectionInspection.refreshedAt` is a `Date`. Over JSON it is still an ISO string." },
  { kind: "note", module: "connections", was: "`ConnectionInspection.expiresAt` is an ISO string", now: "`ConnectionInspection.expiresAt` is a `Date`. Over JSON it is still an ISO string." },
  { kind: "note", module: "connections", was: "`ConnectionApproval.createdAt` is an ISO string", now: "`ConnectionApproval.createdAt` is a `Date`. Over JSON it is still an ISO string." },
  { kind: "note", module: "connections", was: "`ConnectionApproval.decidedAt` is an ISO string", now: "`ConnectionApproval.decidedAt` is a `Date`. Over JSON it is still an ISO string." },
]

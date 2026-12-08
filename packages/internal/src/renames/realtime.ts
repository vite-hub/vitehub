import type { RenameRow } from "./types.ts"

export const realtimeRenames: readonly RenameRow[] = [
  { kind: "removed-export", module: "realtime/server", name: "notifyRealtimeRoom", fix: "Use `useRealtime(name).room(id).notify(body, { users })` from `vite-hub/realtime/server`. It returns `[error, { delivered }]`." },
  { kind: "removed-export", module: "realtime/server", name: "requestRealtimeRoom", fix: "Use `useRealtime(name).room(id, { user }).request(body, { timeout: \"30s\" })` from `vite-hub/realtime/server`. It returns `[error, reply]`." },
  { kind: "removed-export", module: "realtime/server", name: "refreshRealtimeDocument", fix: "Use `useRealtime(name).room(id).refresh()` from `vite-hub/realtime/server`. It returns `[error, { reseeded }]`." },
  { kind: "removed-export", module: "realtime/server", name: "RealtimeRefreshOptions", fix: "Delete the type. `useRealtime(name).room(id).refresh()` takes no options." },
  { kind: "removed-option", module: "realtime/server", call: "notifyRealtimeRoom", name: "durableObjects", fix: "Delete `durableObjects`. `useRealtime(name).room(id)` finds the Durable Object binding of the build." },
  { kind: "removed-option", module: "realtime/server", call: "requestRealtimeRoom", name: "durableObjects", fix: "Delete `durableObjects`. `useRealtime(name).room(id)` finds the Durable Object binding of the build." },
  { kind: "removed-option", module: "realtime/server", call: "refreshRealtimeDocument", name: "durableObjects", fix: "Delete `durableObjects`. `useRealtime(name).room(id)` finds the Durable Object binding of the build." },
  { kind: "tuple-result", module: "realtime/server", use: "useRealtime", receiver: "room()", methods: ["notify", "people", "refresh", "request"] },
]

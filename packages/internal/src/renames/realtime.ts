import type { RenameRow } from "./types.ts"

export const realtimeRenames: readonly RenameRow[] = [
  { kind: "removed-export", module: "realtime", name: "createRealtimeEditorExtensions", fix: "Import `createRealtimeEditorExtensions` from `vite-hub/realtime/editor`.", importOnly: true },
  { kind: "removed-export", module: "realtime", name: "defineRealtimeEditor", fix: "Import `defineRealtimeEditor` from `vite-hub/realtime/editor`.", importOnly: true },
  { kind: "removed-export", module: "realtime", name: "readRealtimeStatus", fix: "Import `readRealtimeStatus` from `vite-hub/realtime/editor`.", importOnly: true },
  { kind: "removed-export", module: "realtime", name: "realtimeDocumentLayout", fix: "Import `realtimeDocumentLayout` from `vite-hub/realtime/editor`.", importOnly: true },
  { kind: "removed-export", module: "realtime", name: "realtimeMarkdownEditor", fix: "Import `realtimeMarkdownEditor` from `vite-hub/realtime/editor`.", importOnly: true },
  { kind: "removed-export", module: "realtime/server", name: "createRealtimeHandler", fix: "Delete the manual handler. `vitehub({ realtime })` generates the Realtime route and its handler for every host." },
  { kind: "removed-export", module: "realtime/server", name: "RealtimeHandler", fix: "Delete the type. `vitehub({ realtime })` generates the Realtime route and its handler." },
  { kind: "removed-export", module: "realtime/server", name: "RealtimeHandlerOptions", fix: "Delete the type. Configure the bus with `vitehub({ realtime: { driver } })`." },
  { kind: "removed-export", module: "realtime/server", name: "RealtimeBus", fix: "Import `RealtimeBus` from `vite-hub/realtime/bus`.", importOnly: true },
  { kind: "removed-export", module: "realtime/server", name: "RealtimeBusMessage", fix: "Import `RealtimeBusMessage` from `vite-hub/realtime/bus`.", importOnly: true },
  { kind: "removed-export", module: "realtime/server", name: "RealtimeRoomRecord", fix: "Import `RealtimeRoomRecord` from `vite-hub/realtime/bus`.", importOnly: true },
  { kind: "removed-export", module: "realtime/server", name: "notifyRealtimeRoom", fix: "Use `useRealtime(name).room(id).notify(body, { users })` from `vite-hub/realtime/server`. It returns `[error, { delivered }]`." },
  { kind: "removed-export", module: "realtime/server", name: "requestRealtimeRoom", fix: "Use `useRealtime(name).room(id, { user }).request(body, { timeout: \"30s\" })` from `vite-hub/realtime/server`. It returns `[error, reply]`." },
  { kind: "removed-export", module: "realtime/server", name: "refreshRealtimeDocument", fix: "Use `useRealtime(name).room(id).refresh()` from `vite-hub/realtime/server`. It returns `[error, { reseeded }]`." },
  { kind: "removed-export", module: "realtime/server", name: "RealtimeRefreshOptions", fix: "Delete the type. `useRealtime(name).room(id).refresh()` takes no options." },
  { kind: "removed-option", module: "realtime/server", call: "notifyRealtimeRoom", name: "durableObjects", fix: "Delete `durableObjects`. `useRealtime(name).room(id)` finds the Durable Object binding of the build." },
  { kind: "removed-option", module: "realtime/server", call: "requestRealtimeRoom", name: "durableObjects", fix: "Delete `durableObjects`. `useRealtime(name).room(id)` finds the Durable Object binding of the build." },
  { kind: "removed-option", module: "realtime/server", call: "refreshRealtimeDocument", name: "durableObjects", fix: "Delete `durableObjects`. `useRealtime(name).room(id)` finds the Durable Object binding of the build." },
  { kind: "tuple-result", module: "realtime/server", use: "useRealtime", receiver: "room()", methods: ["notify", "people", "refresh", "request"] },
  { kind: "note", module: "realtime", was: "`savedAt` of the document save status is an ISO string or `null`", now: "`savedAt` is a `Date` or `null`. Over JSON it is still an ISO string." },
]

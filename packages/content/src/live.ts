import { invariant } from "@vite-hub/internal/invariant"

/**
 * Content live editing, as installed by generated host output when a Realtime authority serves the Content Realtime
 * Definition. The slot is process-wide, so the Content runtime, its Console actions, and the generated Nitro plugin
 * share it without importing each other.
 */
export interface ContentLiveInstall {
  /** The Realtime Definition that serves Content documents, such as `content`. Rooms are `<collection>/<id>`. */
  definition: string
  /** The generated definition checks signed Console requests for this room. */
  signed?: true
  /** Tells the open room of a document that a write outside the room changed it. */
  refresh: (documentId: string) => Promise<unknown>
}

const liveKey: unique symbol = Symbol.for("vitehub.content.live")
// SAFETY: This module owns the process slot shared by separately bundled generated plugins and the Content runtime.
const scope = globalThis as typeof globalThis & { [liveKey]?: ContentLiveInstall }

/** Install Content live editing for this process. Generated host output calls it; applications do not. */
export function installContentLive(install: ContentLiveInstall): void {
  invariant(
    install !== null && Object(install) === install && String(install.definition) === install.definition && install.definition && install.refresh instanceof Function,
    "generated host output calls installContentLive() with the definition and refresh that it builds",
  )
  scope[liveKey] = Object.freeze({ ...install })
}

/** The installed Content live editing, or undefined when the host has no Realtime authority for it. */
export function contentLive(): ContentLiveInstall | undefined {
  return scope[liveKey]
}

/** The Realtime room of one document: the collection name, then the document id. */
export function contentLiveRoom(collection: string, id: string): string {
  return `${collection}/${id}`
}

/** The room of a tenant's document: `@<tenant>/` before the room of the base content, which no collection name starts with. */
export function contentTenantRoom(tenant: string | null | undefined, room: string): string {
  return tenant ? `@${tenant}/${room}` : room
}

/** The tenant of a room, or null for the base content, and the room without the tenant. */
export function contentRoomTenant(room: string): { tenant: string | null, room: string } {
  const slash = room.indexOf("/")
  return room.startsWith("@") && slash !== -1 ? { tenant: room.slice(1, slash), room: room.slice(slash + 1) } : { tenant: null, room }
}

/**
 * The `content.sessions` token that a live room holds the lease with. It depends only on the document, so a room that
 * restarts, such as a Durable Object that woke up, takes over its own lease.
 */
export async function contentLiveSession(collection: string, id: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${collection}\0${id}`)))
  return `live-${Array.from(bytes.subarray(0, 16), byte => byte.toString(16).padStart(2, "0")).join("")}`
}

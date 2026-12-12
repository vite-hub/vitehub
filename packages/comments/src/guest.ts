import type { CommentUser } from "./client-types.ts"
import type { CommentsGuest } from "./rest-transport.ts"

const guestKey = "vitehub-comments-guest"

/** The guest name and id that this browser saved, the same one that the overlay uses. */
export function readCommentsGuest(): CommentsGuest | undefined {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(guestKey) ?? "null")
    if (value && typeof value === "object" && "id" in value && "name" in value && typeof value.id === "string" && typeof value.name === "string") return { id: value.id, name: value.name }
  }
  catch {
    // Storage may be disabled or contain invalid JSON; treat as no saved guest.
  }
}

const savedListeners = new Set<(guest: CommentsGuest) => void>()

/** Saves the name that a guest typed. The id stays when the guest saved a name before. */
export function saveCommentsGuest(name: string): CommentsGuest {
  const guest = { id: readCommentsGuest()?.id ?? crypto.randomUUID(), name }
  localStorage.setItem(guestKey, JSON.stringify(guest))
  for (const listener of savedListeners) listener(guest)
  return guest
}

/** Calls `listener` each time `saveCommentsGuest()` saves a guest on this page. Returns a function that stops it. */
export function onCommentsGuestSaved(listener: (guest: CommentsGuest) => void): () => void {
  savedListeners.add(listener)
  return () => savedListeners.delete(listener)
}

export function commentsGuestUser(guest: CommentsGuest): CommentUser {
  return { id: `guest:${guest.id}`, name: guest.name, guest: true }
}

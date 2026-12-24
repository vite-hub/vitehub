import type { CommentsUser, CommentUser } from "./types.ts"

/**
 * Guests name themselves in the browser. Their ids start with this, so a stored guest stays a guest. It lives here,
 * not in the store, so the comment operations load without drizzle-orm.
 */
export const guestIdPrefix = "guest:"

export function isGuestId(id: string): boolean {
  return id.startsWith(guestIdPrefix)
}

/**
 * Public identity for stored comments and notifications; policies keep the full user. A guest id gets the `guest:`
 * prefix, so a guest stays a guest in the Database and never owns the messages of a person with the same id.
 */
export function personOf(user: CommentUser): CommentUser {
  const guest = user.guest === true || isGuestId(user.id)
  return {
    id: guest && !isGuestId(user.id) ? `${guestIdPrefix}${user.id}` : user.id,
    ...(user.name ? { name: user.name } : {}),
    ...(text(user.username) ? { username: user.username } : {}),
    ...(user.kind === "agent" || user.kind === "user" ? { kind: user.kind } : {}),
    ...(user.image ? { image: user.image } : {}),
    ...(guest ? { guest: true } : {}),
  }
}

/** A non-empty string, or undefined. User records come from apps and Auth, so their fields are untrusted. */
export function text(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined
}

/** The author that a comment keeps for a user: the name, else the email, else "Someone", and the image. */
export function authorOf(user: CommentsUser): CommentUser {
  const author: CommentUser = { id: user.id, name: (text(user.name) ?? text(user.email) ?? "Someone").slice(0, 256) }
  const image = text(user.image)
  if (image) author.image = image
  if (user.guest === true) author.guest = true
  return author
}

/** The guest that the overlay names in its request headers after a person without an account types a name. */
export function guestFromHeaders(headers: Headers): CommentUser | undefined {
  const id = headers.get("x-vitehub-comments-guest-id")
  const name = headers.get("x-vitehub-comments-guest-name")
  if (!id || !name || id.length > 64) return
  try {
    const decoded = decodeURIComponent(name).trim().slice(0, 64)
    return decoded ? { id: `${guestIdPrefix}${id}`, name: decoded, guest: true } : undefined
  }
  catch {
    return undefined
  }
}

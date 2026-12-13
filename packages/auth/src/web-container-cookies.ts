import { isWebContainer } from "@vite-hub/web-container/env"

import type { BetterAuthOptions } from "better-auth"

let reported = false

/**
 * The preview proxy of a WebContainer drops `HttpOnly` `Set-Cookie` headers, so a session would never persist.
 * There, Auth clears `HttpOnly` on Better Auth cookies. Other hosts keep Better Auth's default.
 * An `httpOnly` value that the Auth Definition sets always wins.
 */
export function withWebContainerCookies<TOptions extends Pick<BetterAuthOptions, "advanced">>(options: TOptions): TOptions {
  if (!isWebContainer()) return options
  const attributes = options.advanced?.defaultCookieAttributes
  if (attributes?.httpOnly !== undefined) return options
  if (!reported) {
    reported = true
    console.info("[vitehub] Auth clears HttpOnly on session cookies in a WebContainer, because the WebContainer preview proxy drops HttpOnly Set-Cookie headers.")
  }
  return { ...options, advanced: { ...options.advanced, defaultCookieAttributes: { ...attributes, httpOnly: false } } }
}

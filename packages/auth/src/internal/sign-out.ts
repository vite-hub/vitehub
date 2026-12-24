/*
 * The sign-out of `useUserSession()` in every framework entry: Better Auth's call without its redirect, then the
 * session of the page set to `null`, the `onSignOut()` listeners, and the next page.
 */
import { authNuxtBridge as bridge } from "../nuxt-bridge.ts"
import { loadLazyAuthClient } from "./lazy-client.ts"

import type { StoreClient } from "./session-wake.ts"

const signOutListeners = new Set<() => unknown>()

/**
 * Calls `listener` in the browser after each `signOut()` of `useUserSession()`, once the server ended the session and
 * before the next page opens. `signOut()` waits for it. Use it to forget data of the person, such as `clearSync()`.
 * Returns a function that stops it.
 */
export function onSignOut(listener: () => unknown): () => void {
  signOutListeners.add(listener)
  return () => {
    signOutListeners.delete(listener)
  }
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? { ...value } : {}
}

export async function signOutOf(client: StoreClient & { signOut: unknown }, clear: (loaded: StoreClient) => void, options: { redirectTo?: string, disableRedirect?: boolean } = {}, fetchOptions: unknown[] = []): Promise<unknown> {
  // SAFETY: Better Auth's `signOut()` also takes `fetchOptions` in its first argument.
  const { redirectTo, fetchOptions: argumentFetchOptions, ...betterAuthOptions } = options as typeof options & { fetchOptions?: unknown }
  const callerFetchOptions: Record<string, unknown> = { ...record(fetchOptions[0]), ...record(argumentFetchOptions) }
  const callerSuccess = callerFetchOptions.onSuccess
  let succeeded: { context: unknown } | undefined
  const merged = {
    ...callerFetchOptions,
    body: { ...record(callerFetchOptions.body), disableRedirect: true },
    onSuccess(context: unknown) {
      succeeded = { context }
    },
  }
  // SAFETY: every Better Auth client has `signOut()`, which answers with a promise.
  const result = await (client.signOut as (...args: unknown[]) => Promise<unknown>)({ ...betterAuthOptions, disableRedirect: true, fetchOptions: merged })
  const answer = typeof result === "object" && result !== null && "data" in result && "error" in result ? result : { data: result, error: null }
  if (answer.error) return result
  if (!("window" in globalThis)) {
    if (typeof callerSuccess === "function" && succeeded) await callerSuccess(succeeded.context)
    return result
  }
  clear(await loadLazyAuthClient(client))
  const settled = await Promise.allSettled([...signOutListeners].map(async listener => listener()))
  for (const failure of settled) {
    if (failure.status === "rejected") console.error("[vitehub] An onSignOut() listener failed.", failure.reason)
  }
  if (typeof callerSuccess === "function" && succeeded) await callerSuccess(succeeded.context)
  // SAFETY: a browser has `location`; anything else with a `window` may not, so it stays optional.
  const location = (globalThis as { location?: { assign(url: string): void } }).location
  const data: unknown = answer.data
  if (!options.disableRedirect && typeof data === "object" && data !== null) {
    const providerPage: unknown = Reflect.get(data, "url")
    if (typeof providerPage === "string" && /^https?:\/\//i.test(providerPage)) {
      location?.assign(providerPage)
      Reflect.set(data, "redirect", true)
      return result
    }
  }
  if (bridge.signOutHandler) await bridge.signOutHandler(redirectTo)
  else if (redirectTo) location?.assign(redirectTo)
  return result
}

import { webPushErrors } from "./errors.ts"

import type { Result } from "@vite-hub/runtime"
import type { WebPushInstance } from "./push.ts"
import type { WebPush, WebPushErrorCode } from "./types.ts"

export { createWebPush } from "./push.ts"
export type { CreateWebPushOptions, WebPushInstance } from "./push.ts"
export type { WebPushDatabase } from "./store.ts"
export type { WebPush, WebPushErrorCode, WebPushMessage, WebPushNotification, WebPushOwner, WebPushReport, WebPushSendOptions, WebPushSubscriptionInput, WebPushTarget } from "./types.ts"

const installedKey = Symbol.for("vitehub.web-push")

/** Puts the Web Push of the app in place. The generated Nitro plugin calls it. */
export function installWebPush(instance: WebPushInstance): void {
  Reflect.set(globalThis, installedKey, instance)
}

/** The Web Push that the generated Nitro plugin put in place. */
export function installedWebPush(): WebPushInstance | undefined {
  // SAFETY: Only installWebPush() writes this process slot.
  return Reflect.get(globalThis, installedKey) as WebPushInstance | undefined
}

function withInstalled<T>(call: (instance: WebPushInstance) => Promise<Result<T, WebPushErrorCode>>): Promise<Result<T, WebPushErrorCode>> {
  const instance = installedWebPush()
  return instance ? call(instance) : Promise.resolve([webPushErrors.WEB_PUSH_NOT_INSTALLED(), undefined])
}

/**
 * Sends notifications to the browsers and native apps of a user.
 *
 * ```ts
 * const [error, report] = await webPush.send({ to: { user: user.id }, title: "Build finished", url: "/builds/42" }, { event })
 * ```
 */
export const webPush: WebPush = {
  send: (message, options) => withInstalled(instance => instance.send(message, options)),
  save: (subscription, owner) => withInstalled(instance => instance.save(subscription, owner)),
  remove: target => withInstalled(instance => instance.remove(target)),
  publicKey: () => withInstalled(instance => instance.publicKey()),
}

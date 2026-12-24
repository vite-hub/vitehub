import { pushErrors } from "./errors.ts"

import type { Result } from "@vite-hub/runtime"
import type { PushInstance } from "./push.ts"
import type { Push, PushErrorCode } from "./types.ts"

export { createPush } from "./push.ts"
export type { CreatePushOptions, PushInstance } from "./push.ts"
export type { PushDatabase } from "./store.ts"
export type { Push, PushErrorCode, PushMessage, PushNotification, PushOwner, PushReport, PushSendOptions, PushSubscriptionInput, PushTarget } from "./types.ts"

const installedKey = Symbol.for("vitehub.push")

/** Puts the Push of the app in place. The generated Nitro plugin calls it. */
export function installPush(instance: PushInstance): void {
  Reflect.set(globalThis, installedKey, instance)
}

/** The Push that the generated Nitro plugin put in place. */
export function installedPush(): PushInstance | undefined {
  // SAFETY: Only installPush() writes this process slot.
  return Reflect.get(globalThis, installedKey) as PushInstance | undefined
}

function withInstalled<T>(call: (instance: PushInstance) => Promise<Result<T, PushErrorCode>>): Promise<Result<T, PushErrorCode>> {
  const instance = installedPush()
  return instance ? call(instance) : Promise.resolve([pushErrors.PUSH_NOT_INSTALLED(), undefined])
}

/**
 * Sends notifications to the browsers and native apps of a user.
 *
 * ```ts
 * const [error, report] = await push.send({ to: { user: user.id }, title: "Build finished", url: "/builds/42" }, { event })
 * ```
 */
export const push: Push = {
  send: (message, options) => withInstalled(instance => instance.send(message, options)),
  save: (subscription, owner) => withInstalled(instance => instance.save(subscription, owner)),
  remove: target => withInstalled(instance => instance.remove(target)),
  publicKey: () => withInstalled(instance => instance.publicKey()),
}

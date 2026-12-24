import type { Duration, Result } from "@vite-hub/runtime"

export type PushErrorCode = "PUSH_KEYS_UNREADABLE" | "PUSH_MESSAGE_INVALID" | "PUSH_NOT_INSTALLED" | "PUSH_OPERATION_FAILED" | "PUSH_SUBSCRIPTION_INVALID" | "PUSH_TABLES_MISSING"

/** Every browser and app of a user, or the one native app of that user with this id. */
export interface PushTarget {
  user: string
  device?: string
}

/** What `subscription.toJSON()` returns in a browser. A native app builds the same object. */
export interface PushSubscriptionInput {
  endpoint: string
  keys: { p256dh: string, auth: string }
}

export interface PushOwner {
  user: string
  /** The id of the Auth session. The subscription gets nothing after the session ends. */
  session?: string
  /** Your own id for a native app, which `send({ to: { user, device } })` finds. */
  device?: string
}

export interface PushNotification {
  title: string
  body?: string
  /** A path or URL of this app that a click opens. The default is the start page. */
  url?: string
  /** A notification replaces the earlier one with the same tag. */
  tag?: string
}

export type PushMessage = {
  to: PushTarget
  /** Your own JSON fields. A native app reads them beside `title`. */
  data?: Record<string, unknown>
  /**
   * How long the push service keeps the message for a device that is offline.
   * @default "1d"
   */
  ttl?: Duration
} & (PushNotification | { title?: undefined, data: Record<string, unknown> })

/** How many devices got the message, are gone, or failed. All three are 0 when the target has no device. */
export interface PushReport {
  sent: number
  gone: number
  failed: number
}

export interface PushSendOptions {
  /** The request event. Auth settings that read the request need it. */
  event?: unknown
}

export interface Push {
  /** Sends one message. It resolves after every push service answered. */
  send: (message: PushMessage, options?: PushSendOptions) => Promise<Result<PushReport, PushErrorCode>>
  /** Saves the subscription of a native app. The browser client saves its own. */
  save: (subscription: PushSubscriptionInput, owner: PushOwner) => Promise<Result<void, PushErrorCode>>
  /** Deletes the subscriptions of a user, or of one native app of the user. */
  remove: (target: PushTarget) => Promise<Result<void, PushErrorCode>>
  /** The VAPID public key that a native app subscribes with. */
  publicKey: () => Promise<Result<string, PushErrorCode>>
}


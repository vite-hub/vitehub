import type { Duration, Result } from "@vite-hub/runtime"

export type WebPushErrorCode = "WEB_PUSH_KEYS_UNREADABLE" | "WEB_PUSH_MESSAGE_INVALID" | "WEB_PUSH_NOT_INSTALLED" | "WEB_PUSH_OPERATION_FAILED" | "WEB_PUSH_SUBSCRIPTION_INVALID" | "WEB_PUSH_TABLES_MISSING"

/** Every browser and app of a user, or the one native app of that user with this id. */
export interface WebPushTarget {
  user: string
  device?: string
}

/** What `subscription.toJSON()` returns in a browser. A native app builds the same object. */
export interface WebPushSubscriptionInput {
  endpoint: string
  keys: { p256dh: string, auth: string }
}

export interface WebPushOwner {
  user: string
  /** The id of the Auth session. The subscription gets nothing after the session ends. */
  session?: string
  /** Your own id for a native app, which `send({ to: { user, device } })` finds. */
  device?: string
}

export interface WebPushNotification {
  title: string
  body?: string
  /** A path or URL of this app that a click opens. The default is the start page. */
  url?: string
  /** A notification replaces the earlier one with the same tag. */
  tag?: string
}

export type WebPushMessage = {
  to: WebPushTarget
  /** Your own JSON fields. A native app reads them beside `title`. */
  data?: Record<string, unknown>
  /**
   * How long the push service keeps the message for a device that is offline.
   * @default "1d"
   */
  ttl?: Duration
} & (WebPushNotification | { title?: undefined, data: Record<string, unknown> })

/** How many devices got the message, are gone, or failed. All three are 0 when the target has no device. */
export interface WebPushReport {
  sent: number
  gone: number
  failed: number
}

export interface WebPushSendOptions {
  /** The request event. Auth settings that read the request need it. */
  event?: unknown
}

export interface WebPush {
  /** Sends one message. It resolves after every push service answered. */
  send: (message: WebPushMessage, options?: WebPushSendOptions) => Promise<Result<WebPushReport, WebPushErrorCode>>
  /** Saves the subscription of a native app. The browser client saves its own. */
  save: (subscription: WebPushSubscriptionInput, owner: WebPushOwner) => Promise<Result<void, WebPushErrorCode>>
  /** Deletes the subscriptions of a user, or of one native app of the user. */
  remove: (target: WebPushTarget) => Promise<Result<void, WebPushErrorCode>>
  /** The VAPID public key that a native app subscribes with. */
  publicKey: () => Promise<Result<string, WebPushErrorCode>>
}


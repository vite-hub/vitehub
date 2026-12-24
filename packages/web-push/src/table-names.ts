/**
 * The schema keys of `webPushSchema` and their SQL names. Its own module, so the Vite plugin lists the tables without
 * loading Drizzle during config resolution.
 */
export const webPushTableNames: Readonly<Record<"webPushKeys" | "webPushSubscriptions", string>> = { webPushKeys: "vitehub_web_push_keys", webPushSubscriptions: "vitehub_web_push_subscriptions" }

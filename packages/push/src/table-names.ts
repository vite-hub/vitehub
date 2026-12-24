/**
 * The schema keys of `pushSchema` and their SQL names. Its own module, so the Vite plugin lists the tables without
 * loading Drizzle during config resolution.
 */
export const pushTableNames: Readonly<Record<"pushKeys" | "pushSubscriptions", string>> = { pushKeys: "vitehub_push_keys", pushSubscriptions: "vitehub_push_subscriptions" }

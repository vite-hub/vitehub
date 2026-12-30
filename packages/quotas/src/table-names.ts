/**
 * The schema keys of `quotasSchema` and their SQL names. Its own module, so the Vite plugin lists the tables without
 * loading Drizzle during config resolution.
 */
export const quotasTableNames: Readonly<Record<string, string>> = { quotaUsage: "vitehub_quota_usage", quotaHolds: "vitehub_quota_holds" }

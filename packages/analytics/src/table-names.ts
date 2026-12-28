/**
 * The schema keys of `analyticsSchema` and their SQL names. Its own module, so the Vite plugin lists the tables without
 * loading Drizzle during config resolution.
 */
export const analyticsTableNames: Readonly<Record<string, string>> = { analyticsEvents: "vitehub_analytics_events", analyticsSalts: "vitehub_analytics_salts" }

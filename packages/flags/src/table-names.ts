/** The route of the flags, below the app base. */
export const flagsRoute = "/_vitehub/flags"

/** The schema keys of `flagsSchema` and their SQL names, without Drizzle, for the Vite plugin. */
export const flagsTableNames: Readonly<Record<string, string>> = { flagRules: "vitehub_flags", flagChoices: "vitehub_flag_users" }

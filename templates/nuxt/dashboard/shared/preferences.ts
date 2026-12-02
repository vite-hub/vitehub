import { z } from "zod"
import { statuses } from "./feedback"

export const PreferencesSchema = z.object({
  inboxStatus: z.enum(["all", ...statuses]).default("open"),
  density: z.enum(["comfortable", "compact"]).default("comfortable"),
})

export type Preferences = z.output<typeof PreferencesSchema>

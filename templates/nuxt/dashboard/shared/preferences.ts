import * as v from "valibot"
import { statuses } from "./feedback"

export const PreferencesSchema = v.object({
  inboxStatus: v.optional(v.picklist(["all", ...statuses]), "open"),
  density: v.optional(v.picklist(["comfortable", "compact"]), "comfortable"),
})

export type Preferences = v.InferOutput<typeof PreferencesSchema>

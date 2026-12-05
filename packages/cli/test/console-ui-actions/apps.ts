import { browser } from "./reasons.ts"

import type { ConsoleUiActions } from "./types.ts"

/** The Console UI actions of apps. Replace `"pending"` with `{ operation }` when the operation exists. */
export const appsUiActions: ConsoleUiActions = {
  "app-check": { operation: "apps.check" },
  "app-copy-link": { uiOnly: browser },
  "app-favorite": { uiOnly: "The favorite is kept in the browser." },
  "app-link": { operation: "apps.link" },
  "app-open": { uiOnly: browser },
  "app-rename": "pending",
  "app-switch": { uiOnly: browser },
  "app-unlink": { operation: "apps.unlink" },
  "app-visit": { uiOnly: browser },
}

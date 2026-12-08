import { browser } from "./reasons.ts"

import type { ConsoleUiActions } from "./types.ts"

export const appsUiActions: ConsoleUiActions = {
  "app-check": { operation: "apps.check" },
  "app-copy-link": { uiOnly: browser },
  "app-favorite": { uiOnly: "The favorite is kept in the browser." },
  "app-link": { operation: "apps.link" },
  "app-move": { operation: "apps.move" },
  "app-open": { uiOnly: browser },
  "app-rename": { operation: "apps.rename" },
  "app-switch": { uiOnly: browser },
  "app-unlink": { operation: "apps.unlink" },
  "app-visit": { uiOnly: browser },
}

import type { ConsoleUiActions } from "./types.ts"

export const trashUiActions: ConsoleUiActions = {
  "trash-list": { operation: "trash.list" },
  "trash-purge": { operation: "trash.purge" },
  "trash-restore": { operation: "trash.restore" },
}

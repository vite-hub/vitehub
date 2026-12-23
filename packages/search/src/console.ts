import type { ViteHubConsoleOperationSection } from "@vite-hub/internal/console"

/** Console section for the indexes of `server/search/`. It lists the result of `search-index.list`. */
export const searchConsoleSection: ViteHubConsoleOperationSection = {
  description: "See each search index of the app and the number of rows in it.",
  icon: "i-vitehub-search",
  id: "search-index",
  label: "Search",
  view: {
    columns: [
      { key: "name", label: "Index" },
      { key: "fields", label: "Fields" },
      { key: "entries", label: "Rows" },
    ],
    kind: "operation-view",
    notice: "`vitehub search-index test <index> <query>` shows the best rows for a query. `vitehub search-index rebuild <index>` adds the rows that the index does not have, replaces the text that changed, and removes the rows that are gone.",
    operation: "search-index.list",
  },
}

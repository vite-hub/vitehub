import type { ViteHubConsoleOperationSection } from "@vite-hub/internal/console"

/** Console section for the indexes of `server/search/`. It lists the result of `search-index.list`, with a rebuild on each row. */
export const searchConsoleSection: ViteHubConsoleOperationSection = {
  description: "See each search index of the app and the number of rows in it.",
  icon: "i-vitehub-search",
  id: "search-index",
  label: "Search",
  view: {
    actions: [{
      confirm: "Rebuild {name}? It adds the rows that the index does not have, replaces the text that changed, and removes the rows that are gone.",
      input: { index: "name" },
      label: "Rebuild",
      operation: "search-index.rebuild",
      resume: true,
    }],
    columns: [
      { key: "name", label: "Index" },
      { key: "fields", label: "Fields" },
      { key: "entries", label: "Rows" },
    ],
    kind: "operation-view",
    notice: "`vitehub search-index test <index> <query>` shows the best rows for a query.",
    operation: "search-index.list",
  },
}

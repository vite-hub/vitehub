import { defineErrors } from "@vite-hub/runtime"

const message = { why: ({ message }: { message: string }) => message }

export const searchErrors = /*#__PURE__*/ defineErrors({
  docs: "https://vitehub.dev/docs/search/diagnostics",
  codes: {
    SEARCH_CURSOR_INVALID: {
      why: ({ index, cursor }: { index: string, cursor: string }) => `The rebuild of the search index ${JSON.stringify(index)} got the cursor of the index ${JSON.stringify(cursor)}.`,
      fix: "Pass the `next` of a rebuild only to the next call for the same index, or start the rebuild again without a cursor.",
      status: 400,
    },
    SEARCH_DATABASE_FAILED: {
      why: "The Database of the search index did not answer.",
      fix: "Read `error.cause` for the Database error. When the cause names a missing table such as `vitehub_search`, run `vitehub database generate` and `vitehub database migrate`.",
      status: 503,
    },
    SEARCH_DATABASE_OFF: {
      why: "Search keeps its index in the Database, but the app has no Database.",
      fix: "Turn on `database` in `vitehub()`, or remove the files of `server/search/`.",
    },
    SEARCH_DEFINITION_INVALID: {
      ...message,
      fix: "Default-export `defineSearch({ fields: [\"title\", \"text\"], rows })` from `server/search/<name>.ts`. `fields` has one to four field names, most important first. `rows({ after, limit })` returns the rows of the index in pages.",
    },
    SEARCH_INDEX_UNKNOWN: {
      why: ({ index }: { index: string }) => `The app has no search index named ${JSON.stringify(index)}.`,
      fix: "Pass the name of a file of `server/search/`, such as `useSearch(\"posts\")` for `server/search/posts.ts`. `vitehub search-index list` shows the indexes.",
      status: 404,
    },
    SEARCH_NOT_INSTALLED: {
      why: "The app has no search indexes. The code runs outside the ViteHub server, or the app has no `server/search/` files.",
      fix: "Add `server/search/<name>.ts` that default-exports `defineSearch({ ... })`, then start the app again. In a test, call `installSearch({ indexes, useDatabase })` from `@vite-hub/search/runtime` first.",
    },
    SEARCH_ROWS_INVALID: {
      ...message,
      fix: "Make `rows({ after, limit })` return at most `limit` rows that come after the row whose id is `after`, in the same order each time. An empty list ends the rebuild.",
    },
    SEARCH_ROW_INVALID: {
      ...message,
      fix: "Pass `{ id, ...fields }` with a string `id` that is not empty, and a string, `null`, or `undefined` for each field of `defineSearch()`.",
      status: 400,
    },
  },
})
